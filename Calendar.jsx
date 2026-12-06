import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ExternalLink, Link2, Plus, RefreshCw, RotateCw } from 'lucide-react';
import PageHeader from './PageHeader.jsx';
import { supabase } from './supabaseClient.js';

const WORKSHOP_ID = 'e2ff2d9c-4e4f-475d-88b5-bbfca33240a5';

const GOOGLE_TOKEN_KEY = 'bildiagnos-google-calendar-token';
const RESOURCE_IDS = new Set(['ranulfo-1', 'ranulfo-2', 'extra']);
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const SHIFT_START = 8;
const MECHANIC_END = 17;
const SHIFT_END = 18.5;

function localInputValue(date = new Date()) {
  const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}
function googleDate(value) {
  return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}
function googleEventUrl(a) {
  const start = googleDate(a.starts_at);
  const end = googleDate(a.ends_at || new Date(new Date(a.starts_at).getTime() + 60 * 60 * 1000));
  const title = [a.plate_snapshot, a.reason].filter(Boolean).join(' · ') || 'Bildiagnos';
  const details = [a.notes, a.plate_snapshot ? 'Registreringsnummer: ' + a.plate_snapshot : ''].filter(Boolean).join('\n');
  const p = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: start + '/' + end, details });
  return 'https://calendar.google.com/calendar/render?' + p.toString();
}
function googlePayload(a) {
  const resource = RESOURCE_IDS.has(a.calendar_resource) ? a.calendar_resource : 'ranulfo-1';
  const start = new Date(a.starts_at);
  const end = new Date(a.ends_at || start.getTime() + 60 * 60 * 1000);
  const allDay = end.getTime() - start.getTime() >= 23 * 60 * 60 * 1000;
  const date = value => new Date(value).toLocaleDateString('sv-SE');
  return {
    summary: [a.plate_snapshot, a.reason].filter(Boolean).join(' · ') || 'Bildiagnos',
    description: [String(a.notes || '').replace(/\n?\[BILDIAGNOS_LANE:[^\]]+\]/g, ''), a.plate_snapshot ? 'Registreringsnummer: ' + a.plate_snapshot : '', 'Bildiagnos appointment: ' + a.id].filter(Boolean).join('\n'),
    start: allDay ? { date: date(start) } : { dateTime: start.toISOString(), timeZone: 'Europe/Stockholm' },
    end: allDay ? { date: date(end) } : { dateTime: end.toISOString(), timeZone: 'Europe/Stockholm' },
    extendedProperties: { private: { bildiagnosResource: resource, bildiagnosAppointmentId: a.id } }
  };
}

function fromGoogleEvent(event) {
  const start = event.start?.dateTime || event.start?.date;
  const end = event.end?.dateTime || event.end?.date;
  const startDate = event.start?.dateTime ? new Date(start) : new Date(`${start}T00:00:00`);
  const endDate = event.end?.dateTime ? new Date(end) : new Date(`${end}T00:00:00`);
  const summary = String(event.summary || 'Reserva');
  const [first, ...rest] = summary.split(/\s+[·–—-]\s+/);
  const isPlate = /^[A-ZÅÄÖ]{3}\s?\d{2,3}[A-Z0-9]?$/i.test(first || '');
  const resource = event.extendedProperties?.private?.bildiagnosResource;
  const laneTag = String(event.description || '').match(/\[BILDIAGNOS_LANE:(ranulfo-1|ranulfo-2|extra)\]/)?.[1];
  const body = String(event.description || '')
    .replace(/\n?\[BILDIAGNOS_LANE:[^\]]+\]/g, '')
    .replace(/\n?Bildiagnos appointment: [^\n]+/g, '')
    .replace(/\n?Registreringsnummer: [^\n]+/g, '')
    .trim();
  return {
    starts_at: startDate.toISOString(), ends_at: endDate.toISOString(),
    reason: (isPlate ? rest.join(' · ') : summary) || 'Reserva',
    plate_snapshot: isPlate ? first.replace(/\s/g, '').toUpperCase() : null,
    notes: body || null,
    calendar_resource: RESOURCE_IDS.has(resource) ? resource : (laneTag || 'ranulfo-1'),
    status: event.status === 'cancelled' ? 'cancelled' : 'scheduled'
  };
}

export default function Calendar({ onOpenOrder }) {
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [message, setMånadsage] = useState('');
  const [googleToken, setGoogleToken] = useState(() => sessionStorage.getItem(GOOGLE_TOKEN_KEY) || '');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [selectedDay, setSelectedDay] = useState(() => new Date().toLocaleDateString('sv-SE'));
  const [selectedAppointment, setSelectedAppointment] = useState(null);
  const [draftLane, setDraftLane] = useState('ranulfo-1');
  const [menuAppointment, setMenuAppointment] = useState(null);
  const previewRef = useRef(null);
  const dragRef = useRef(null);
  const syncRef = useRef(null);
  const [dragPreview, setDragPreview] = useState(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const [workBusy, setWorkBusy] = useState(false);
  useEffect(() => { const id = window.setInterval(() => setClockNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);
  const now = new Date();
  const [form, setForm] = useState({
    plate: '', reason: '', startsAt: localInputValue(now),
    endsAt: localInputValue(new Date(now.getTime() + 60 * 60 * 1000)), notes: ''
  });

  async function load() {
    setLoading(true);
    const { data, error } = await supabase
      .from('appointments')
      .select('id,starts_at,ends_at,reason,status,plate_snapshot,notes,calendar_resource,updated_at,work_order_id,google_calendar_id,google_event_id,google_synced_at,google_sync_status,work_started_at,work_finished_at,work_paused_at,work_paused_seconds,work_planned_extra_minutes,work_waiting_reason')
      .eq('workshop_id', WORKSHOP_ID)
      .order('starts_at', { ascending: true });
    if (error) setMånadsage('No se pudo cargar el calendario: ' + error.message);
    else setAppointments(data || []);
    setLoading(false);
  }

  useEffect(() => {
    load();

    supabase.auth.getSession().then(({ data }) => {
      const token = data.session?.provider_token;
      if (token) {
        sessionStorage.setItem(GOOGLE_TOKEN_KEY, token);
        setGoogleToken(token);
        setMånadsage('Google Calendar conectado. Sincronizando citas…');
      }
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      const token = session?.provider_token;
      if (token) {
        sessionStorage.setItem(GOOGLE_TOKEN_KEY, token);
        setGoogleToken(token);
      }
    });

    const channel = supabase.channel('bildiagnos-appointments')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'appointments', filter: 'workshop_id=eq.' + WORKSHOP_ID }, load)
      .subscribe();

    return () => {
      authListener.subscription.unsubscribe();
      supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    if (!googleToken) return undefined;
    let active = true;
    const run = () => { if (active) syncRef.current?.(); };
    const first = window.setTimeout(run, 400);
    const interval = window.setInterval(run, 120000);
    return () => { active = false; window.clearTimeout(first); window.clearInterval(interval); };
  }, [googleToken]);

  async function connectGoogle() {
    setGoogleBusy(true);
    setMånadsage('Abriendo autorización de Google…');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        scopes: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
        redirectTo: window.location.href.split('#')[0],
        queryParams: {
          access_type: 'offline',
          prompt: 'consent'
        }
      }
    });
    if (error) {
      setGoogleBusy(false);
      setMånadsage('No se pudo iniciar la autorización de Google: ' + error.message);
    }
  }

  async function pushToGoogle(a) {
    const token = googleToken || sessionStorage.getItem(GOOGLE_TOKEN_KEY);
    if (!token) {
      setMånadsage('Primero conecta Google Calendar.');
      return false;
    }
    setGoogleBusy(true);
    try {
      const url = a.google_event_id
        ? `${CALENDAR_API}/calendars/${encodeURIComponent(a.google_calendar_id || 'primary')}/events/${encodeURIComponent(a.google_event_id)}`
        : `${CALENDAR_API}/calendars/${encodeURIComponent(a.google_calendar_id || 'primary')}/events`;
      const response = await fetch(url, {
        method: a.google_event_id ? 'PATCH' : 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(googlePayload(a))
      });
      if (response.status === 401) {
        sessionStorage.removeItem(GOOGLE_TOKEN_KEY);
        setGoogleToken('');
        throw new Error('La autorización de Google expiró. Pulsa “Conectar Google Calendar” otra vez.');
      }
      if (!response.ok) {
        const body = await response.text();
        throw new Error('Google Calendar respondió ' + response.status + ': ' + body.slice(0, 180));
      }
      const event = await response.json();
      const { error } = await supabase.from('appointments').update({
        google_calendar_id: a.google_calendar_id || 'primary',
        google_event_id: event.id,
        google_synced_at: new Date().toISOString(),
        google_sync_status: 'synced'
      }).eq('id', a.id);
      if (error) throw error;
      setMånadsage('Reserva sincronizada con Google Calendar.');
      await load();
      return true;
    } catch (error) {
      await supabase.from('appointments').update({ google_sync_status: 'error' }).eq('id', a.id);
      setMånadsage(error.message || 'No se pudo sincronizar con Google Calendar.');
      return false;
    } finally {
      setGoogleBusy(false);
    }
  }

  async function syncWithGoogle() {
    const token = googleToken || sessionStorage.getItem(GOOGLE_TOKEN_KEY);
    if (!token || googleBusy) return;
    setGoogleBusy(true);
    setMånadsage('Sincronizando cambios de Google Calendar y Bildiagnos…');
    try {
      const min = new Date(Date.now() - 30 * 86400000).toISOString();
      const max = new Date(Date.now() + 365 * 86400000).toISOString();
      let nextPageToken = '';
      const remote = [];
      do {
        const params = new URLSearchParams({ timeMin: min, timeMax: max, singleEvents: 'true', showDeleted: 'true', maxResults: '2500' });
        if (nextPageToken) params.set('pageToken', nextPageToken);
        const response = await fetch(`${CALENDAR_API}/calendars/primary/events?${params}`, { headers: { Authorization: `Bearer ${token}` } });
        if (response.status === 401) throw new Error('La autorización de Google expiró. Vuelve a conectar Google Calendar.');
        if (!response.ok) throw new Error(`Google Calendar respondió ${response.status}.`);
        const page = await response.json();
        remote.push(...(page.items || []));
        nextPageToken = page.nextPageToken || '';
      } while (nextPageToken);

      const { data: localRows, error: loadError } = await supabase.from('appointments')
        .select('id,starts_at,ends_at,reason,status,plate_snapshot,notes,calendar_resource,updated_at,google_calendar_id,google_event_id,google_synced_at,google_sync_status,work_started_at,work_finished_at,work_paused_at,work_paused_seconds,work_planned_extra_minutes,work_waiting_reason')
        .eq('workshop_id', WORKSHOP_ID);
      if (loadError) throw loadError;
      const byGoogleId = new Map((localRows || []).filter(a => a.google_event_id).map(a => [`${a.google_calendar_id || 'primary'}:${a.google_event_id}`, a]));
      const byAppointmentId = new Map((localRows || []).map(a => [a.id, a]));
      let imported = 0, pulled = 0, pushed = 0, cancelled = 0;
      for (const event of remote) {
        if (/^Revisar Fortnox$/i.test(event.summary || '')) continue;
        if (!event.id || event.status === 'cancelled' && !byGoogleId.has(`primary:${event.id}`)) continue;
        const linkedAppointment = event.extendedProperties?.private?.bildiagnosAppointmentId
          ? byAppointmentId.get(event.extendedProperties.private.bildiagnosAppointmentId)
          : null;
        const directMatch = byGoogleId.get(`primary:${event.id}`);
        if (!directMatch && linkedAppointment && !linkedAppointment.google_event_id) {
          const { error } = await supabase.from('appointments').update({
            google_calendar_id: 'primary', google_event_id: event.id,
            google_synced_at: new Date().toISOString(), google_sync_status: 'synced'
          }).eq('id', linkedAppointment.id);
          if (error) throw error;
          continue;
        }
        const current = directMatch || linkedAppointment;
        if (!current) {
          if (event.status === 'cancelled' || !event.start || !event.end) continue;
          const row = fromGoogleEvent(event);
          const { error } = await supabase.from('appointments').insert({
            workshop_id: WORKSHOP_ID, ...row, google_calendar_id: 'primary', google_event_id: event.id,
            google_synced_at: new Date().toISOString(), google_sync_status: 'synced'
          });
          if (error && error.code !== '23505') throw error;
          if (!error) imported++;
          continue;
        }
        const lastSync = current.google_synced_at ? new Date(current.google_synced_at).getTime() : 0;
        const remoteTime = event.updated ? new Date(event.updated).getTime() : 0;
        const localTime = current.updated_at ? new Date(current.updated_at).getTime() : 0;
        if (event.status === 'cancelled') {
          if (current.status !== 'cancelled') {
            const { error } = await supabase.from('appointments').update({ status: 'cancelled', google_synced_at: new Date().toISOString(), google_sync_status: 'synced' }).eq('id', current.id);
            if (error) throw error;
            cancelled++;
          }
        } else if (remoteTime > lastSync && remoteTime >= localTime) {
          const { error } = await supabase.from('appointments').update({
            ...fromGoogleEvent(event), google_calendar_id: 'primary', google_event_id: event.id,
            google_synced_at: new Date().toISOString(), google_sync_status: 'synced'
          }).eq('id', current.id);
          if (error) throw error;
          pulled++;
        } else if (localTime > lastSync) {
          const ok = await pushToGoogle(current);
          if (ok) pushed++;
        }
      }
      for (const appointment of localRows || []) {
        if (!appointment.google_event_id && appointment.status !== 'cancelled') {
          if (await pushToGoogle(appointment)) pushed++;
        }
      }
      await load();
      setMånadsage(`Sincronización terminada: ${imported} importadas, ${pulled} recibidas de Google, ${pushed} enviadas a Google${cancelled ? `, ${cancelled} canceladas` : ''}.`);
    } catch (error) {
      if (/401|expiró/i.test(String(error.message))) {
        sessionStorage.removeItem(GOOGLE_TOKEN_KEY);
        setGoogleToken('');
      }
      setMånadsage(error.message || 'No se pudo sincronizar Google Calendar.');
    } finally {
      setGoogleBusy(false);
    }
  }
  syncRef.current = syncWithGoogle;

  async function save(e) {
    e.preventDefault();
    setMånadsage('');
    const plate = form.plate.replace(/\s+/g, '').toUpperCase();
    const { data, error } = await supabase.from('appointments').insert({
      workshop_id: WORKSHOP_ID,
      starts_at: new Date(form.startsAt).toISOString(),
      ends_at: form.endsAt ? new Date(form.endsAt).toISOString() : null,
      reason: form.reason || null,
      plate_snapshot: plate || null,
      notes: [form.notes, '[BILDIAGNOS_LANE:' + draftLane + ']'].filter(Boolean).join('\n'),
      calendar_resource: draftLane,
      status: 'scheduled',
      google_sync_status: googleToken ? 'pending' : null
    }).select('id,starts_at,ends_at,reason,status,plate_snapshot,notes,calendar_resource,updated_at,work_order_id,google_calendar_id,google_event_id,google_synced_at,google_sync_status,work_started_at,work_finished_at,work_paused_at,work_paused_seconds,work_planned_extra_minutes,work_waiting_reason').single();
    if (error) { setMånadsage('No se pudo guardar: ' + error.message); return; }
    setShowForm(false);
    setMånadsage('Reserva guardada en Bildiagnos.');
    if (googleToken && data) await pushToGoogle(data);
    else await load();
  }

  async function saveAppointment(appointment, updates) {
    const { data, error } = await supabase.from('appointments').update(updates)
      .eq('id', appointment.id).eq('workshop_id', WORKSHOP_ID).select('*').single();
    if (error) throw error;
    setAppointments(rows => rows.map(row => row.id === appointment.id ? { ...row, ...data } : row));
    if (data.google_event_id && googleToken) await pushToGoogle(data);
    return data;
  }

  const LANES = [{id:'ranulfo-1',name:'Ranulfo 1',detail:'Lift 1'},{id:'ranulfo-2',name:'Ranulfo 2',detail:'Lift 2'},{id:'extra',name:'Extra',detail:'Trabajo rápido'}];
  function laneOf(a) { return (RESOURCE_IDS.has(a.calendar_resource) ? a.calendar_resource : null) || String(a.notes||'').match(/\[BILDIAGNOS_LANE:(ranulfo-1|ranulfo-2|extra)\]/)?.[1] || 'ranulfo-1'; }
  function setLane(notes,lane) { return String(notes||'').replace(/\[BILDIAGNOS_LANE:(ranulfo-1|ranulfo-2|extra)\]/g,'').trim() + '\n[BILDIAGNOS_LANE:' + lane + ']'; }
  const dayAppointments = appointments.filter(a => new Date(a.starts_at).toLocaleDateString('sv-SE') === selectedDay).sort((a,b) => new Date(a.starts_at)-new Date(b.starts_at));
  const pendingParts = appointments.filter(a => a.status === 'waiting_parts' || /Flemming|Björn/i.test(`${a.reason || ''} ${a.notes || ''}`));
  function shiftDay(n) { const d = new Date(selectedDay + 'T12:00:00'); d.setDate(d.getDate()+n); setSelectedDay(d.toLocaleDateString('sv-SE')); setSelectedAppointment(null); }
  const beginHour=SHIFT_START, endHour=SHIFT_END, hourSpan=SHIFT_END-SHIFT_START;
  function hourOf(v) { const d=new Date(v); return d.getHours()+d.getMinutes()/60; }
  function position(a) {
    const start=Math.max(beginHour,Math.min(endHour,hourOf(a.starts_at)));
    const finish=Math.min(endHour,hourOf(a.ends_at || new Date(new Date(a.starts_at).getTime()+3600000)) + Number(a.work_planned_extra_minutes||0)/60);
    return {left:(start-beginHour)/hourSpan*100+'%', width:Math.max(1,(finish-start)/hourSpan*100)+'%'};
  }
  function pointerStart(e,a,mode) {
    if (e.button !== 0 || workBusy) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const track=e.currentTarget.closest('[data-calendar-track]');
    const rect=track.getBoundingClientRect();
    dragRef.current={id:a.id,mode,x:e.clientX,rect,start:new Date(a.starts_at).getTime(),end:new Date(a.ends_at||new Date(new Date(a.starts_at).getTime()+3600000)).getTime()+Number(a.work_planned_extra_minutes||0)*60000,lane:laneOf(a),a};
  }
  function pointerMove(e) {
    const d=dragRef.current;
    if (!d) return;
    const delta=Math.round(((e.clientX-d.x)/d.rect.width*hourSpan*60)/15)*15*60000;
    let start=d.start,end=d.end;
    if(d.mode==='move'){start+=delta;end+=delta;}
    if(d.mode==='left')start=Math.min(end-15*60000,start+delta);
    if(d.mode==='right')end=Math.max(start+15*60000,end+delta);
    const laneElement=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-lane]');
    const lane=laneElement?.dataset.lane||d.lane;
    const next={id:d.id,start,end,lane};
    previewRef.current=next;
    setDragPreview(next);
  }
  async function pointerEnd(e) {
    const d=dragRef.current;
    if(!d)return;
    dragRef.current=null;
    const preview=previewRef.current;
    previewRef.current=null;
    setDragPreview(null);
    if(!preview || (preview.start===d.start&&preview.end===d.end&&preview.lane===d.lane))return;
    const start=new Date(preview.start),end=new Date(preview.end);
    if(start.toLocaleDateString('sv-SE')!==selectedDay || end.toLocaleDateString('sv-SE')!==selectedDay){setMånadsage('Mueve la cita dentro del día seleccionado.');return;}
    const updates={starts_at:start.toISOString(),ends_at:end.toISOString(),work_planned_extra_minutes:0,calendar_resource:preview.lane,notes:setLane(d.a.notes,preview.lane)};
    setWorkBusy(true);
    try {const saved=await saveAppointment(d.a,updates);setSelectedAppointment(prev=>prev?.id===d.id?saved:prev);}
    catch(error){setMånadsage('No se pudo mover la cita: '+error.message);}
    setWorkBusy(false);
  }
  function displayAppointment(a) { return dragPreview?.id===a.id ? {...a,starts_at:new Date(dragPreview.start).toISOString(),ends_at:new Date(dragPreview.end).toISOString(),work_planned_extra_minutes:0} : a; }
  async function saveManualTime(a, field, value) {
    if (!value) return;
    const [h,m]=value.split(':').map(Number);
    const d=new Date(field==='starts_at'?a.starts_at:(a.ends_at||new Date(new Date(a.starts_at).getTime()+3600000)));
    d.setHours(h,m,0,0);
    const start=field==='starts_at'?d.getTime():new Date(a.starts_at).getTime();
    const end=field==='ends_at'?d.getTime():new Date(a.ends_at||new Date(new Date(a.starts_at).getTime()+3600000)).getTime();
    if(end<=start){setMånadsage('La hora de fin debe ser posterior al inicio.');return;}
    const updates={[field]:d.toISOString(),work_planned_extra_minutes:0};
    try {const saved=await saveAppointment(a,updates);setSelectedAppointment(prev=>prev?.id===a.id?saved:prev);setMenuAppointment(prev=>prev?.id===a.id?saved:prev);}
    catch(error){setMånadsage('No se pudo guardar: '+error.message);}
  }
  function status(a) {
    if (a.status === 'waiting_parts' || /Flemming|Björn/i.test(`${a.reason || ''} ${a.notes || ''}`)) return {color:'#d97706',label:'Pendiente de repuestos',remaining:''};
    const started=a.work_started_at ? new Date(a.work_started_at).getTime() : 0;
    const finished=a.work_finished_at ? new Date(a.work_finished_at).getTime() : 0;
    const paused=a.work_paused_at ? new Date(a.work_paused_at).getTime() : 0;
    const planned=Math.max(60000,new Date(a.ends_at||new Date(new Date(a.starts_at).getTime()+3600000)).getTime()-new Date(a.starts_at).getTime()+Number(a.work_planned_extra_minutes||0)*60000);
    const elapsed=started?Math.max(0,(finished||paused||clockNow)-started-Number(a.work_paused_seconds||0)*1000):0;
    if(finished) return {color:'#e58a27',label:'Terminado',remaining:''};
    if(paused) return {color:'#aeb6c2',label:'Pausado · esperando piezas',remaining:''};
    if(!started) return {color:'#aeb6c2',label:'Sin comenzar',remaining:''};
    if(elapsed>=planned) return {color:'#dc4545',label:'Tiempo excedido',remaining:Math.ceil((elapsed-planned)/60000)+' min extra'};
    return {color:'#24a66b',label:'Trabajando',remaining:Math.ceil((planned-elapsed)/60000)+' min restantes'};
  }
  async function workAction(a,action) {
    if(workBusy) return;
    setWorkBusy(true);
    try {
      const now=new Date().toISOString();
      let change={};
      if(action==='start') change={work_started_at:now,work_finished_at:null,work_paused_at:null,work_paused_seconds:0,work_waiting_reason:null};
      if(action==='pause') change={work_paused_at:now,work_waiting_reason:'Väntar på reservdelar'};
      if(action==='resume') change={work_paused_at:null,work_paused_seconds:Number(a.work_paused_seconds||0)+Math.floor((Date.now()-new Date(a.work_paused_at).getTime())/1000),work_waiting_reason:null};
      if(action==='finish') change={work_finished_at:now,work_paused_seconds:Number(a.work_paused_seconds||0)+(a.work_paused_at?Math.floor((Date.now()-new Date(a.work_paused_at).getTime())/1000):0),work_paused_at:null};
      if(action==='extend') change={work_planned_extra_minutes:Number(a.work_planned_extra_minutes||0)+30};
      if(action==='shorten') change={work_planned_extra_minutes:Math.max(-Math.floor((new Date(a.ends_at||new Date(new Date(a.starts_at).getTime()+3600000)).getTime()-new Date(a.starts_at).getTime())/60000)+15,Number(a.work_planned_extra_minutes||0)-30)};
      const {error}=await supabase.from('appointments').update(change).eq('id',a.id).eq('workshop_id',WORKSHOP_ID);
      if(error) throw error;
      setSelectedAppointment({...a,...change});
      await load();
    } catch(error) { setMånadsage('No se pudo guardar: '+error.message); }
    finally {setWorkBusy(false);}
  }

  const grouped = useMemo(() => {
    const out = new Map();
    for (const a of appointments) {
      const key = new Date(a.starts_at).toLocaleDateString('sv-SE');
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(a);
    }
    return [...out.entries()].sort(([a],[b]) => a.localeCompare(b));
  }, [appointments]);

  return (
    <>
      <PageHeader title="Kalender" subtitle="Reservas del taller · Europe/Stockholm" action="Ny bokning" onAction={() => setShowForm(v => !v)} />
      <div className="calendar-toolbar">
        <button className={googleToken ? 'secondary-button google-connected' : 'primary-button'} onClick={connectGoogle} disabled={googleBusy}>
          <Link2 size={17}/>{googleToken ? 'Google conectado' : 'Conectar Google Calendar'}
        </button>
        {googleToken && <button className="secondary-button" onClick={syncWithGoogle} disabled={googleBusy}><RefreshCw size={17}/>{googleBusy ? 'Sincronizando…' : 'Sincronizar ahora'}</button>}
        <a className="secondary-button calendar-link" href="https://calendar.google.com/calendar/u/0/r" target="_blank" rel="noreferrer">
          <CalendarDays size={18}/> Abrir Google Calendar <ExternalLink size={15}/>
        </a>
        <button className="secondary-button" onClick={load}><RefreshCw size={17}/> Actualizar</button>
      </div>

      <div className="calendar-message">Horario mecánico 08:00–17:00 · administración 17:00–18:30 · zona horaria Europe/Stockholm</div>
      {message && <div className="calendar-message">{message}</div>}

      {pendingParts.length > 0 && <section className="calendar-parts-pending" aria-label="Pendientes de repuestos">
        <strong>Pendientes de repuestos</strong>
        {pendingParts.map(a => <button key={a.id} type="button" onClick={() => {setSelectedDay(new Date(a.starts_at).toLocaleDateString('sv-SE'));setSelectedAppointment(a);}}>
          {a.reason || a.plate_snapshot || 'Trabajo pendiente'} <span>{new Date(a.starts_at).toLocaleDateString('sv-SE',{day:'numeric',month:'short'})}</span>
        </button>)}
      </section>}

      {showForm && (
        <form className="card order-form calendar-form" onSubmit={save}>
          <h2>Ny bokning</h2>
          <label>Registreringsnummer<input value={form.plate} onChange={e => setForm({...form, plate:e.target.value})} placeholder="FGU510" /></label>
          <label>Arbete / motivo<input value={form.reason} onChange={e => setForm({...form, reason:e.target.value})} placeholder="Servicio, diagnóstico..." /></label>
          <div className="calendar-form-grid">
            <label>Inicio<input type="datetime-local" required value={form.startsAt} onChange={e => setForm({...form, startsAt:e.target.value})} /></label>
            <label>Fin<input type="datetime-local" value={form.endsAt} onChange={e => setForm({...form, endsAt:e.target.value})} /></label>
          </div>
          <label>Ubicación<select value={draftLane} onChange={e=>setDraftLane(e.target.value)}><option value="ranulfo-1">Ranulfo 1 · Lift 1</option><option value="ranulfo-2">Ranulfo 2 · Lift 2</option><option value="extra">Extra · sin lift</option></select></label>
          <label>Notas<textarea value={form.notes} onChange={e => setForm({...form, notes:e.target.value})} /></label>
          <div className="form-actions"><button type="button" className="secondary-button" onClick={() => setShowForm(false)}>Avbryt</button><button className="primary-button"><Plus size={17}/> Spara reserva</button></div>
        </form>
      )}

      <section className="card" style={{marginTop:16}}>
        <div style={{display:'flex',alignItems:'center',justifyContent:'center',gap:12,flexWrap:'wrap',marginBottom:14}}>
          <button type="button" className="secondary-button" onClick={()=>shiftDay(-1)}>◀</button>
          <strong>{new Date(selectedDay+'T12:00:00').toLocaleDateString('sv-SE',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</strong>
          <button type="button" className="secondary-button" onClick={()=>shiftDay(1)}>▶</button>
          <button type="button" className="secondary-button" onClick={()=>setSelectedDay(new Date().toLocaleDateString('sv-SE'))}>Hoy</button>
          <input type="date" aria-label="Fecha" value={selectedDay} onChange={e=>{setSelectedDay(e.target.value);setSelectedAppointment(null);}}/>
        </div>
        <div className="calendar-desktop-timeline" style={{overflowX:'auto'}}>
          <div style={{minWidth:850}}>
            <div style={{display:'grid',gridTemplateColumns:'115px 1fr',borderBottom:'2px solid #b7c7db'}}>
              <strong style={{padding:10}}>Taller</strong>
              <div style={{display:'grid',gridTemplateColumns:'repeat(10,minmax(0,1fr)) minmax(0,0.5fr)',background:'#dce7f5'}}>
                {Array.from({length:11},(_,i)=><div key={i} style={{borderLeft:'1px solid #b7c7db',textAlign:'center',padding:'10px 0',fontSize:12,background:i>=9?'#fef3c7':'transparent'}}>{String(i+8).padStart(2,'0')}:00</div>)}
              </div>
            </div>
            <div className="calendar-hours-note"><span>Mecánica · 08:00–17:00</span><span>Administración · 17:00–18:30</span></div>
            {dayAppointments.some(a => a.ends_at && new Date(a.ends_at)-new Date(a.starts_at) >= 23*60*60*1000) && <div className="calendar-all-day">
              <strong>Todo el día / hora por confirmar</strong>
              {dayAppointments.filter(a => a.ends_at && new Date(a.ends_at)-new Date(a.starts_at) >= 23*60*60*1000).map(a => <button type="button" key={a.id} onClick={() => setSelectedAppointment(a)}>{a.reason || a.plate_snapshot}</button>)}
            </div>}
            {LANES.map(lane=>{
              const items=dayAppointments.filter(a=> !(a.ends_at && new Date(a.ends_at)-new Date(a.starts_at) >= 23*60*60*1000) && (dragPreview?.id===a.id ? dragPreview.lane : laneOf(a))===lane.id);
              return <div key={lane.id} style={{display:'grid',gridTemplateColumns:'115px 1fr',minHeight:80,borderBottom:'1px solid #ccd5df'}}>
                <div style={{padding:10,borderRight:'1px solid #b7c7db'}}><strong>{lane.name}</strong><div style={{fontSize:11,color:'#64748b'}}>{lane.id==='ranulfo-1'?'Elevador de entrada':lane.id==='ranulfo-2'?'Elevador del fondo':'Trabajos rápidos'}</div></div>
                <div data-lane={lane.id} data-calendar-track="true" style={{position:'relative',minHeight:Math.max(80,items.length*44+8),backgroundImage:'linear-gradient(to right,#d5dce5 1px,transparent 1px)',backgroundSize:'9.5238095% 100%'}}>
                  <div aria-hidden="true" style={{position:'absolute',left:`${(MECHANIC_END-SHIFT_START)/hourSpan*100}%`,width:`${(SHIFT_END-MECHANIC_END)/hourSpan*100}%`,top:0,bottom:0,background:'#fef3c7',pointerEvents:'none'}}/>
                  {items.map((a,i)=>{const shown=displayAppointment(a),p=position(shown),st=status(a);return <div key={a.id} onPointerDown={e=>pointerStart(e,a,'move')} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={()=>{dragRef.current=null;previewRef.current=null;setDragPreview(null);}} onContextMenu={e=>{e.preventDefault();setMenuAppointment(a);setSelectedAppointment(a);}} onClick={()=>{if(!dragPreview)setSelectedAppointment(a);}} title={a.reason||'Arrastra para mover'} style={{position:'absolute',zIndex:1,top:6+i*44,left:p.left,width:p.width,minWidth:68,height:36,background:st.color,border:'1px solid #64748b',borderRadius:4,color:'#172b3a',cursor:'grab',overflow:'hidden',fontSize:12,padding:'2px 9px',touchAction:'none',userSelect:'none'}}>
                    {<span onPointerDown={e=>{e.stopPropagation();pointerStart(e,a,'left');}} style={{position:'absolute',left:0,top:0,bottom:0,width:8,background:'#ffffff70',cursor:'ew-resize'}}/>}
                    <strong>{a.plate_snapshot||a.reason||'Reserva'}</strong><div style={{fontSize:10,whiteSpace:'nowrap'}}>{st.label}</div>
                    {<span onPointerDown={e=>{e.stopPropagation();pointerStart(e,a,'right');}} style={{position:'absolute',right:0,top:0,bottom:0,width:9,background:'#ffffff70',cursor:'ew-resize'}}/>}
                  </div>;})}
                  {selectedDay===new Date(clockNow).toLocaleDateString('sv-SE')&&hourOf(clockNow)>=beginHour&&hourOf(clockNow)<=endHour&&<div aria-label="Hora actual" style={{position:'absolute',left:((hourOf(clockNow)-beginHour)/hourSpan*100)+'%',top:0,bottom:0,width:2,background:'#e11d48',zIndex:4,pointerEvents:'none'}}/>}
                </div>
              </div>;
            })}
          </div>
        </div>
        <div className="calendar-mobile-list">
          {dayAppointments.map(a => {
            const allDay = a.ends_at && new Date(a.ends_at)-new Date(a.starts_at) >= 23*60*60*1000;
            const lane = LANES.find(item => item.id === laneOf(a));
            return <button className="calendar-mobile-event" type="button" key={a.id} onClick={() => setSelectedAppointment(a)}>
              <span>{allDay ? 'Todo el día · hora por confirmar' : `${new Date(a.starts_at).toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})}–${new Date(a.ends_at || a.starts_at).toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})}`}</span>
              <strong>{a.plate_snapshot || a.reason || 'Reserva'}</strong>
              {a.plate_snapshot && <span>{a.reason}</span>}
              <small>{lane?.name} · {status(a).label}</small>
            </button>;
          })}
        </div>
        {loading&&<p>Cargando citas…</p>}
        {!loading&&dayAppointments.length===0&&<p>Sin reservas para este día.</p>}
        {menuAppointment&&<div role="menu" style={{border:'1px solid #9ba9bc',borderRadius:8,padding:12,marginTop:12,background:'#f3f6fa'}}>
          <strong>Opciones · {menuAppointment.plate_snapshot||menuAppointment.reason}</strong>
          <div style={{display:'flex',flexWrap:'wrap',gap:8,marginTop:8}}>
            {!menuAppointment.work_started_at&&<button type="button" className="primary-button" disabled={workBusy} onClick={()=>workAction(menuAppointment,'start')}>▶ Play</button>}
            {menuAppointment.work_started_at&&!menuAppointment.work_finished_at&&!menuAppointment.work_paused_at&&<button type="button" className="secondary-button" disabled={workBusy} onClick={()=>workAction(menuAppointment,'pause')}>⏸ Pausa</button>}
            {menuAppointment.work_paused_at&&!menuAppointment.work_finished_at&&<button type="button" className="primary-button" disabled={workBusy} onClick={()=>workAction(menuAppointment,'resume')}>▶ Continuar</button>}
            {menuAppointment.work_started_at&&!menuAppointment.work_finished_at&&<button type="button" className="secondary-button" disabled={workBusy} onClick={()=>workAction(menuAppointment,'finish')}>■ Stop</button>}
            {menuAppointment.plate_snapshot&&<button type="button" className="secondary-button" onClick={()=>onOpenOrder?.(menuAppointment.plate_snapshot)}>Orden</button>}
            <button type="button" className="secondary-button" onClick={()=>setMenuAppointment(null)}>Cerrar</button>
          </div>
        </div>}
        {selectedAppointment&&<div style={{borderTop:'1px solid #ccd5df',marginTop:14,paddingTop:14}}>
          <h3>{selectedAppointment.plate_snapshot||'Cita'} · {selectedAppointment.reason||'Trabajo'}</h3>
          <p>{new Date(selectedAppointment.starts_at).toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})}–{new Date(selectedAppointment.ends_at||selectedAppointment.starts_at).toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})} · {status(selectedAppointment).label} {status(selectedAppointment).remaining}</p>
          {selectedAppointment.notes&&<p>{selectedAppointment.notes.replace(/\\[BILDIAGNOS_LANE:[^\\]]+\\]/g,'')}</p>}
          <div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:12}}>
            <label>Inicio <input type="time" value={new Date(selectedAppointment.starts_at).toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})} onChange={e=>saveManualTime(selectedAppointment,'starts_at',e.target.value)}/></label>
            <label>Fin <input type="time" value={new Date(selectedAppointment.ends_at||new Date(new Date(selectedAppointment.starts_at).getTime()+3600000)).toLocaleTimeString('sv-SE',{hour:'2-digit',minute:'2-digit'})} onChange={e=>saveManualTime(selectedAppointment,'ends_at',e.target.value)}/></label>
            <button type="button" className="secondary-button" onClick={()=>setMenuAppointment(selectedAppointment)}>Opciones · ▶ ⏸ ■</button>
          </div>
          <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
            {!selectedAppointment.work_started_at&&<button type="button" className="primary-button" disabled={workBusy} onClick={()=>workAction(selectedAppointment,'start')}>Iniciar</button>}
            {selectedAppointment.work_started_at&&!selectedAppointment.work_finished_at&&!selectedAppointment.work_paused_at&&<button type="button" className="secondary-button" disabled={workBusy} onClick={()=>workAction(selectedAppointment,'pause')}>Pausar · esperar piezas</button>}
            {selectedAppointment.work_paused_at&&!selectedAppointment.work_finished_at&&<button type="button" className="primary-button" disabled={workBusy} onClick={()=>workAction(selectedAppointment,'resume')}>Continuar</button>}
            {selectedAppointment.work_started_at&&!selectedAppointment.work_finished_at&&<button type="button" className="secondary-button" disabled={workBusy} onClick={()=>workAction(selectedAppointment,'finish')}>Terminar</button>}
            <button type="button" className="secondary-button" disabled={workBusy} onClick={()=>workAction(selectedAppointment,'shorten')}>−30 min</button>
            <button type="button" className="secondary-button" disabled={workBusy} onClick={()=>workAction(selectedAppointment,'extend')}>+30 min</button>
          </div>
          {selectedAppointment.google_event_id&&<small className="sync-ok">Sincronizada con Google Calendar</small>}
          <button type="button" className="secondary-button" style={{marginTop:8}} onClick={()=>setSelectedAppointment(null)}>Cerrar detalles</button>
        </div>}
      </section>
    </>
  );
}
