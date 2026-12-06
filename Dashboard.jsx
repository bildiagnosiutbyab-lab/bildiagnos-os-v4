import { useEffect, useState } from 'react';
import PageHeader from './PageHeader.jsx';
import { supabase } from './supabaseClient.js';
import { loadRelationalOrders } from './ordersRepository.js';
import { loadInvoiceStatuses, isOrderActive } from './invoiceStatuses.js';
import { economicHistorySheetRows, financePeriod, loadEconomicYear, stockholmDate, summarizeFinance } from './financeDashboard.js';

const ECONOMIC_SHEETS_SYNC_ENABLED = import.meta.env.VITE_ECONOMIC_SHEETS_SYNC === 'true';

function summarizeOrders(orders, invoices = {}) {
  const today = new Date().toLocaleDateString('sv-SE');
  const retainedOrders = orders.filter((order) => order.status !== 'Cancelada');
  const openOrders = orders.filter((order) => isOrderActive(order, invoices)).length;
  const vehiclesToday = new Set(
    retainedOrders
      .filter((order) => String(order.createdAt || '').startsWith(today))
      .map((order) => order.plate)
      .filter(Boolean)
  ).size;
  const totalSeconds = retainedOrders.reduce(
    (sum, order) => sum + Number(order.accumulatedSeconds || 0),
    0
  );

  return {
    openOrders,
    vehiclesToday,
    hours: (totalSeconds / 3600).toFixed(1),
  };
}

export default function Dashboard({ onNewOrder }) {
  const [summary, setSummary] = useState({
    openOrders: 0,
    vehiclesToday: 0,
    hours: '0.0',
  });
  const [finance, setFinance] = useState({ revenue: 0, invoicedRevenue: 0, receiptRevenue: 0, vat: 0, partsSales: 0, partsCost: 0, labor: 0, collected: 0, dailyRevenue: 0, dailyCollected: 0, unverifiedReceipts: [] });
  const [financePeriodState, setFinancePeriodState] = useState(() => financePeriod());
  const [historyYear, setHistoryYear] = useState(() => Number(stockholmDate().slice(0, 4)));
  const [historyYearDraft, setHistoryYearDraft] = useState(() => String(Number(stockholmDate().slice(0, 4))));
  const [calendarYear, setCalendarYear] = useState(() => Number(stockholmDate().slice(0, 4)));
  const [economicYear, setEconomicYear] = useState(null);
  const [historyMonthKey, setHistoryMonthKey] = useState(() => `${stockholmDate().slice(0, 7)}`);
  const [historyStatus, setHistoryStatus] = useState('');
  const [sheetSyncStatus, setSheetSyncStatus] = useState('');
  const [financeStatus, setFinanceStatus] = useState('');
  const [financeGoals, setFinanceGoals] = useState({});
  const [goalEditorOpen, setGoalEditorOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState({ monthly: '60000', daily: '4500', annual: '1000000' });
  const [goalEditYear, setGoalEditYear] = useState(() => Number(stockholmDate().slice(0, 4)));
  const [goalEditMonthKey, setGoalEditMonthKey] = useState(() => stockholmDate().slice(0, 7));
  const [goalSaveBusy, setGoalSaveBusy] = useState(false);
  const [goalMessage, setGoalMessage] = useState('');
  const [fortnoxStatus, setFortnoxStatus] = useState({
    state: 'idle',
    message: '',
  });

  async function authorizeFortnoxTest() {
    setFortnoxStatus({ state: 'loading', message: 'Preparando autorización de Fortnox Test…' });
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session?.access_token) {
      setFortnoxStatus({ state: 'error', message: 'La sesión ha caducado. Cierra sesión y vuelve a entrar.' });
      return;
    }
    const { data, error } = await supabase.functions.invoke('fortnox-test', {
      body: { action: 'service_authorization_url' },
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (error || !data?.ok || !data?.authorizationUrl) {
      setFortnoxStatus({ state: 'error', message: data?.error || error?.message || 'No se pudo preparar la autorización de Fortnox Test.' });
      return;
    }
    window.location.assign(data.authorizationUrl);
  }

  async function verifyFortnoxTest() {
    setFortnoxStatus({
      state: 'loading',
      message: 'Verificando conexión segura…',
    });

    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError || !session?.access_token) {
      setFortnoxStatus({
        state: 'error',
        message: 'La sesión ha caducado. Cierra sesión y vuelve a entrar.',
      });
      return;
    }

    const { data, error } = await supabase.functions.invoke('fortnox-test', {
      body: { action: 'status' },
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    });

    if (error || !data?.ok || !data?.authenticated) {
      setFortnoxStatus({
        state: 'error',
        message:
          data?.error ||
          error?.message ||
          'No se pudo verificar Fortnox Test.',
      });
      return;
    }

    const company = data.companyName ? `: ${data.companyName}` : '';
    setFortnoxStatus({
      state: 'success',
      message: `Conexión de solo lectura confirmada${company}.`,
    });
  }

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const [orders, invoices] = await Promise.all([loadRelationalOrders(), loadInvoiceStatuses()]);
        if (active) setSummary(summarizeOrders(orders, invoices));
      } catch (error) {
        console.error('No se pudo actualizar el resumen de órdenes y facturas:', error);
      }
    }
    refresh();
    window.addEventListener('focus', refresh);
    const channel = supabase.channel('b-os-dashboard-invoices')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_orders' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fortnox_invoice_jobs' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_email_deliveries' }, refresh)
      .subscribe();
    return () => { active = false; window.removeEventListener('focus', refresh); supabase.removeChannel(channel); };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setCalendarYear(Number(stockholmDate().slice(0, 4))), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setHistoryYear((year) => year === calendarYear - 1 ? calendarYear : year);
    setHistoryYearDraft((year) => Number(year) === calendarYear - 1 ? String(calendarYear) : year);
  }, [calendarYear]);

  useEffect(() => {
    let active = true;
    let loading = false;
    let lastSheetSyncSignature = '';
    const refreshHistory = async () => {
      if (loading) return;
      loading = true;
      try {
        const result = await loadEconomicYear(supabase, historyYear, financeGoals);
        if (!active) return;
        setEconomicYear(result);
        setHistoryMonthKey((current) => current.startsWith(`${historyYear}-`) ? current : `${historyYear}-01`);
        setHistoryStatus('');
        if (ECONOMIC_SHEETS_SYNC_ENABLED) {
          const sheetRows = economicHistorySheetRows(result);
          const signature = JSON.stringify(sheetRows);
          if (signature !== lastSheetSyncSignature) {
            const { data, error } = await supabase.functions.invoke('sync-economic-history-to-sheets', { body: { report: result } });
            if (!active) return;
            if (error || !data?.ok) {
              setSheetSyncStatus('Google Sheets: no se pudo sincronizar. Revisa la configuración segura del servicio.');
            } else {
              lastSheetSyncSignature = signature;
              setSheetSyncStatus(`Google Sheets: ${data.syncedMonths} meses sincronizados.`);
            }
          }
        }
      } catch (error) {
        if (active) setHistoryStatus(`Ekonomihistoriken kunde inte uppdateras: ${error.message || 'läsfel'}`);
      } finally {
        loading = false;
      }
    };
    refreshHistory();
    const timer = window.setInterval(refreshHistory, 300000);
    window.addEventListener('focus', refreshHistory);
    const channel = supabase.channel(`b-os-economic-history-${historyYear}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, refreshHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_items' }, refreshHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, refreshHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_order_services' }, refreshHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_order_parts' }, refreshHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'time_entries' }, refreshHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'audit_log' }, refreshHistory)
      .subscribe();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshHistory);
      supabase.removeChannel(channel);
    };
  }, [historyYear, financeGoals]);

  useEffect(() => {
    let active = true;
    const loadFinance = async () => {
      try {
        const period = financePeriod();
        const [invoiceResult, paymentResult] = await Promise.all([
          supabase.from('invoices').select('id,work_order_id,status,issued_at,subtotal,vat_total,total')
            .gte('issued_at', period.monthStart).lt('issued_at', period.nextMonthStart),
          supabase.from('payments').select('id,invoice_id,work_order_id,method,amount,status,receipt_reference,accepted_at,created_at')
            .eq('status', 'accepted')
            .or(`and(accepted_at.gte.${period.monthStart},accepted_at.lt.${period.nextMonthStart}),and(accepted_at.is.null,created_at.gte.${period.monthStart},created_at.lt.${period.nextMonthStart})`),
        ]);
        if (invoiceResult.error) throw invoiceResult.error;
        if (paymentResult.error) throw paymentResult.error;
        const invoices = (invoiceResult.data || []).map((invoice) => ({
          ...invoice,
          isToday: stockholmDate(new Date(invoice.issued_at)) === period.today,
        }));
        const payments = (paymentResult.data || []).map((payment) => ({
          ...payment,
          isToday: stockholmDate(new Date(payment.accepted_at || payment.created_at)) === period.today,
        }));
        const candidateOrderIds = [...new Set(payments.filter((payment) => !payment.invoice_id && payment.work_order_id).map((payment) => payment.work_order_id))];
        const relatedInvoiceResult = candidateOrderIds.length
          ? await supabase.from('invoices').select('work_order_id,status').in('work_order_id', candidateOrderIds)
          : { data: [], error: null };
        if (relatedInvoiceResult.error) throw relatedInvoiceResult.error;
        const invoicedWorkOrderIds = new Set((relatedInvoiceResult.data || [])
          .filter((invoice) => ['issued', 'paid'].includes(invoice.status))
          .map((invoice) => invoice.work_order_id));
        const receiptOnlyOrderIds = candidateOrderIds.filter((id) => !invoicedWorkOrderIds.has(id));
        const activeInvoiceIds = invoices.filter((invoice) => ['issued', 'paid'].includes(invoice.status)).map((invoice) => invoice.id);
        const [receiptServicesResult, receiptPartsResult, invoiceLinesResult] = await Promise.all([
          receiptOnlyOrderIds.length
            ? supabase.from('work_order_services').select('work_order_id,description,quantity,unit_price,estimated_minutes,status').in('work_order_id', receiptOnlyOrderIds)
            : Promise.resolve({ data: [], error: null }),
          receiptOnlyOrderIds.length
            ? supabase.from('work_order_parts').select('id,work_order_id,quantity,sale_price,actual_cost,status').in('work_order_id', receiptOnlyOrderIds)
            : Promise.resolve({ data: [], error: null }),
          activeInvoiceIds.length
            ? supabase.from('invoice_items').select('item_type,quantity,unit_price,part_line_id').in('invoice_id', activeInvoiceIds)
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (receiptServicesResult.error) throw receiptServicesResult.error;
        if (receiptPartsResult.error) throw receiptPartsResult.error;
        if (invoiceLinesResult.error) throw invoiceLinesResult.error;
        const invoiceLines = invoiceLinesResult.data || [];
        const partLineIds = [...new Set([
          ...invoiceLines.map((line) => line.part_line_id),
          ...(receiptPartsResult.data || []).map((part) => part.id),
        ].filter(Boolean))];
        const costsResult = partLineIds.length
          ? await supabase.from('work_order_parts').select('id,actual_cost').in('id', partLineIds)
          : { data: [], error: null };
        if (costsResult.error) throw costsResult.error;
        const costs = new Map((costsResult.data || []).map((part) => [part.id, Number(part.actual_cost || 0)]));
        const invoiceLabor = invoiceLines.filter((line) => line.item_type === 'service')
          .reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0);
        const invoiceParts = invoiceLines.filter((line) => line.item_type === 'part');
        const invoicePartSales = invoiceParts.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0);
        const invoicePartsCost = invoiceParts.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(costs.get(line.part_line_id) || 0), 0);
        const totals = summarizeFinance({
          invoices,
          payments,
          services: receiptServicesResult.data || [],
          parts: receiptPartsResult.data || [],
          invoicedWorkOrderIds,
        });
        if (!active) return;
        setFinancePeriodState(period);
        setFinance({
          ...totals,
          labor: invoiceLabor + totals.labor,
          partsSales: invoicePartSales + totals.partsSales,
          partsCost: invoicePartsCost + totals.partsCost,
        });
        setFinanceStatus('');
      } catch (error) {
      if (active) setFinanceStatus(`Försäljningen kunde inte uppdateras: ${error.message || 'läsfel'}`);
      }
    };
    loadFinance();
    const timer = window.setInterval(loadFinance, 60000);
    window.addEventListener('focus', loadFinance);
    const channel = supabase.channel('b-os-dashboard-sales')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, loadFinance)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_items' }, loadFinance)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, loadFinance)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_order_services' }, loadFinance)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_order_parts' }, loadFinance)
      .subscribe();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', loadFinance);
      supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    let active = true;
    supabase.from('app_state').select('value').eq('key', 'bildiagnos-finance-goals').maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) { setGoalMessage('De sparade målen kunde inte läsas in.'); return; }
        setFinanceGoals(data?.value && typeof data.value === 'object' ? data.value : {});
      });
    return () => { active = false; };
  }, []);

  const currentGoals = financeGoals[financePeriodState.monthKey] || { monthly: 60000, daily: 4500 };
  const monthlyGoal = Number(currentGoals.monthly || 60000);
  const dailyGoal = Number(currentGoals.daily || 4500);
  const goalPercent = Math.max(0, finance.revenue / monthlyGoal * 100);
  const remaining = Math.max(0, monthlyGoal - finance.revenue);
  const dailyPercent = Math.max(0, finance.dailyRevenue / dailyGoal * 100);
  const selectedHistoryMonth = economicYear?.months.find((month) => month.key === historyMonthKey) || economicYear?.months[0];
  const dailyRemaining = Math.max(0, dailyGoal - finance.dailyRevenue);
  const money = (value) => new Intl.NumberFormat('sv-SE', { style: 'currency', currency: 'SEK' }).format(Number(value || 0));

  async function saveFinanceGoals(event) {
    event.preventDefault();
    const monthly = Math.round(Number(goalDraft.monthly));
    const daily = Math.round(Number(goalDraft.daily));
    const annual = Math.round(Number(goalDraft.annual));
    if (![monthly, daily, annual].every((value) => Number.isFinite(value) && value > 0)) {
      setGoalMessage('Målen måste vara större än noll.');
      return;
    }
    setGoalSaveBusy(true);
    setGoalMessage('Sparar målen…');
    let user;
    try {
      const { data, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      user = data.user;
    } catch (error) {
      setGoalSaveBusy(false);
      setGoalMessage('Sessionen har gått ut. Logga in igen för att spara målen.');
      return;
    }
    if (!user?.id) {
      setGoalSaveBusy(false);
      setGoalMessage('Sessionen har gått ut. Logga in igen för att spara målen.');
      return;
    }
    const nextGoals = {
      ...financeGoals,
      [goalEditMonthKey]: { ...(financeGoals[goalEditMonthKey] || {}), monthly, daily },
      annual: { ...(financeGoals.annual || {}), [String(goalEditYear)]: annual },
    };
    let saveError;
    try {
      const { error } = await supabase.from('app_state').upsert({
        key: 'bildiagnos-finance-goals',
        value: nextGoals,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'key' });
      saveError = error;
    } catch (error) {
      saveError = error;
    }
    setGoalSaveBusy(false);
    if (saveError) {
      setGoalMessage(`Målen kunde inte sparas: ${saveError.message}`);
      return;
    }
    setFinanceGoals(nextGoals);
    setGoalEditorOpen(false);
    setGoalMessage('Målen har sparats för den här månaden.');
  }

  const stats = [
    ['Öppna arbetsorder', String(summary.openOrders)],
    ['Fordon idag', String(summary.vehiclesToday)],
    ['Obetalda fakturor', '—'],
    ['Registrerade timmar', summary.hours],
  ];

  return (
    <>
      <PageHeader
        title="Översikt"
        subtitle="Verkstadens sammanfattning"
        action="Ny arbetsorder"
        onAction={onNewOrder}
      />

      <section className="stats-grid">
        {stats.map(([label, value]) => (
          <article className="card stat-card" key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </article>
        ))}
      </section>

      <section className="card finance-card">
        <div className="finance-heading">
          <div><h2>Mål denna månad</h2><p>Målet räknas utan moms och inkluderar 11 000 kr i hyra.</p></div>
          <div className="finance-goal-actions"><strong>{Math.round(goalPercent)}%</strong><button type="button" className="secondary-button" onClick={() => {
            setGoalEditMonthKey(financePeriodState.monthKey);
            setGoalEditYear(Number(financePeriodState.monthKey.slice(0, 4)));
            setGoalDraft({ monthly: String(monthlyGoal), daily: String(dailyGoal), annual: String(financeGoals.annual?.[financePeriodState.monthKey.slice(0, 4)] || 1000000) });
            setGoalEditorOpen((open) => !open);
            setGoalMessage('');
          }}>Redigera mål</button></div>
        </div>
        <div className="finance-goal-label"><span>Månadsmål <b>{money(monthlyGoal)}</b></span><span>Ackumulerat <b>{money(finance.revenue)}</b></span></div>
        <div className="goal-track" aria-label={`${Math.round(goalPercent)} por ciento de la meta mensual`}><div className="goal-fill" style={{ width: `${Math.min(100, goalPercent)}%` }} /></div>
        {goalEditorOpen && <form className="finance-goal-editor" onSubmit={saveFinanceGoals}>
          <label>Månadsmål utan moms<input type="number" min="1" step="100" value={goalDraft.monthly} onChange={(event) => setGoalDraft({ ...goalDraft, monthly: event.target.value })} /></label>
          <label>Dagsmål utan moms<input type="number" min="1" step="100" value={goalDraft.daily} onChange={(event) => setGoalDraft({ ...goalDraft, daily: event.target.value })} /></label>
          <label>Årsmål utan moms ({goalEditYear})<input type="number" min="1" step="1000" value={goalDraft.annual} onChange={(event) => setGoalDraft({ ...goalDraft, annual: event.target.value })} /></label>
          <button type="submit" className="primary-button" disabled={goalSaveBusy}>{goalSaveBusy ? 'Sparar…' : 'Spara mål'}</button>
        </form>}
        {goalMessage && <p className="finance-note" role="status">{goalMessage}</p>}
        {financeStatus && <p className="fortnox-test-message error" role="alert">{financeStatus}</p>}
        <div className="finance-day-goal">
          <div className="finance-goal-label"><span>Dagsmål <b>{money(dailyGoal)}</b></span><span>Dagens försäljning <b>{money(finance.dailyRevenue)}</b> · {Math.round(dailyPercent)}% · kvar {money(dailyRemaining)}</span></div>
          <div className="goal-track" aria-label={`${Math.round(dailyPercent)} por ciento de la meta diaria`}><div className="goal-fill" style={{ width: `${Math.min(100, dailyPercent)}%` }} /></div>
        </div>
        <div className="finance-grid">
          <div><small>Fakturerat via fakturor utan moms</small><b>{money(finance.invoicedRevenue)}</b></div>
          <div><small>Försäljning via kvitto utan moms</small><b>{money(finance.receiptRevenue)}</b></div>
          <div><small>Kvar till månadsmålet</small><b>{money(remaining)}</b></div>
          <div><small>Kvar till dagsmålet</small><b>{money(dailyRemaining)}</b></div>
          <div><small>Inbetalt denna månad inkl. moms</small><b>{money(finance.collected)}</b></div>
          <div><small>Inbetalt idag inkl. moms</small><b>{money(finance.dailyCollected)}</b></div>
          <div><small>Arbete utan moms</small><b>{money(finance.labor)}</b></div>
          <div><small>Reservdelar sålda utan moms</small><b>{money(finance.partsSales)}</b></div>
          <div><small>Inköpskostnad för reservdelar</small><b>{money(finance.partsCost)}</b></div>
          <div><small>Moms på fakturor och kvitton</small><b>{money(finance.vat)}</b></div>
        </div>
        {finance.unverifiedReceipts.length > 0 && <p className="fortnox-test-message error" role="status">
          <strong>{finance.unverifiedReceipts.length}</strong> kvitto(n) stämmer inte med orderraderna och räknas inte mot målet förrän de har granskats: {finance.unverifiedReceipts.map((payment) => payment.receipt_reference || payment.work_order_id).join(', ')}.
        </p>}
        <p className="finance-note">Fakturor räknas en gång utan moms. Ett kvitto räknas som försäljning bara när ingen faktura finns för samma order och totalsumman stämmer mot orderraderna. Inbetalda belopp visas separat. Hyran på 11 000 kr ingår redan i månadsmålet.</p>
      </section>

      <section className="card finance-history-card">
        <div className="finance-history-heading">
          <div>
            <h2>Ekonomihistorik</h2>
            <p>Månadsavslut sker automatiskt enligt svensk tid. Historiken räknas om vid senare bokföringsrättelser, som finns kvar i ändringsloggen.</p>
          </div>
          <form className="finance-year-form" onSubmit={(event) => {
            event.preventDefault();
            const year = Number(historyYearDraft);
            if (Number.isInteger(year) && year >= 2000 && year <= Number(stockholmDate().slice(0, 4)) + 1) setHistoryYear(year);
          }}>
            <label htmlFor="economic-history-year">År</label>
            <input id="economic-history-year" type="number" min="2000" max={Number(stockholmDate().slice(0, 4)) + 1} value={historyYearDraft} onChange={(event) => setHistoryYearDraft(event.target.value)} />
            <button type="submit" className="secondary-button">Visa år</button>
          </form>
        </div>
        {historyStatus && <p className="fortnox-test-message error" role="alert">{historyStatus}</p>}
        {!economicYear && !historyStatus && <p className="finance-note">Läser in historiken…</p>}
        {economicYear && <>
          <div className="finance-year-summary">
            <div><small>Fakturering hittills exkl. moms</small><b>{money(economicYear.totals.revenue)}</b></div>
            <div><small>Moms</small><b>{money(economicYear.totals.vat)}</b></div>
            <div><small>Totalt inkl. moms</small><b>{money(economicYear.totals.grossRevenue)}</b></div>
            <div><small>Inbetalt under året</small><b>{money(economicYear.totals.collected)}</b></div>
            <div><small>Obetalda fakturor</small><b>{money(economicYear.totals.invoicePending)}</b></div>
            <div><small>Arbetade timmar</small><b>{economicYear.totals.hoursWorked.toFixed(1)} h</b></div>
            <div><small>Fakturerade timmar</small><b>{economicYear.totals.hoursBilled.toFixed(1)} h</b></div>
          </div>
          <p className="finance-note">{ECONOMIC_SHEETS_SYNC_ENABLED ? sheetSyncStatus || 'Sincronizando historial con Google Sheets…' : 'Sincronización con Google Sheets preparada; falta autorizar la cuenta de escritura segura del servidor.'}</p>
          <div className="finance-year-goal">
            <div className="finance-goal-label">
              <span>Meta anual {economicYear.year} <b>{money(economicYear.annualGoal)}</b></span>
              <span>Alcanzado <b>{Math.round(economicYear.annualPercent)}%</b> · falta <b>{money(economicYear.annualRemaining)}</b></span>
            </div>
            <div className="goal-track"><div className="goal-fill" style={{ width: `${Math.min(100, economicYear.annualPercent)}%` }} /></div>
          </div>
          <div className="finance-history-chart" aria-label={`Comparativa mensual de facturación y metas ${economicYear.year}`}>
            {economicYear.months.map((month) => {
              const chartMax = Math.max(month.monthlyGoal, month.revenue, 1);
              return <button type="button" className={`finance-chart-month${month.key === historyMonthKey ? ' selected' : ''}`} key={month.key} onClick={() => setHistoryMonthKey(month.key)} aria-label={`${month.label}: ${money(month.revenue)} de ${money(month.monthlyGoal)}`}>
                <span>{month.label.slice(0, 3)}</span>
                <i><b style={{ width: `${Math.min(100, month.monthlyGoal / chartMax * 100)}%` }} /><em style={{ width: `${Math.min(100, month.revenue / chartMax * 100)}%` }} /></i>
                <small>{money(month.revenue)}</small>
              </button>;
            })}
          </div>
          <div className="finance-chart-legend"><span><i className="goal-key" />Meta mensual</span><span><i className="revenue-key" />Facturación</span></div>
          <div className="finance-year-comparison" aria-label={`Comparación anual ${economicYear.year}`}>
            <h3>Årsjämförelse {economicYear.year}</h3>
            <div><span>Meta</span><i><b style={{ width: '100%' }} /></i><strong>{money(economicYear.annualGoal)}</strong></div>
            <div><span>Resultado</span><i><em style={{ width: `${Math.min(100, economicYear.annualPercent)}%` }} /></i><strong>{money(economicYear.totals.revenue)}</strong></div>
          </div>
          <div className="finance-history-toolbar">
            <label htmlFor="economic-history-month">Mes consultado</label>
            <select id="economic-history-month" value={selectedHistoryMonth?.key || ''} onChange={(event) => setHistoryMonthKey(event.target.value)}>
              {economicYear.months.map((month) => <option key={month.key} value={month.key}>{month.label}</option>)}
            </select>
            {selectedHistoryMonth && <button type="button" className="secondary-button" onClick={() => {
              setGoalEditMonthKey(selectedHistoryMonth.key);
              setGoalEditYear(historyYear);
              setGoalDraft({ monthly: String(selectedHistoryMonth.monthlyGoal), daily: String(financeGoals[selectedHistoryMonth.key]?.daily || 4500), annual: String(economicYear.annualGoal) });
              setGoalEditorOpen(true);
              setGoalMessage('');
            }}>Ändra mål för {historyYear}</button>}
          </div>
          <div className="finance-history-table-wrap">
            <table className="finance-history-table">
              <thead><tr><th>Mes</th><th>Meta ex IVA</th><th>Facturación ex IVA</th><th>IVA</th><th>Total con IVA</th><th>Cobrado</th><th>Facturas pendientes</th><th>Meta alcanzada</th><th>Horas trabajadas</th><th>Horas facturadas</th><th>Correcciones</th></tr></thead>
              <tbody>{economicYear.months.map((month) => <tr key={month.key} className={month.key === historyMonthKey ? 'selected' : ''}>
                <th scope="row"><button type="button" onClick={() => setHistoryMonthKey(month.key)}>{month.label}</button></th>
                <td>{money(month.monthlyGoal)}</td><td>{money(month.revenue)}</td><td>{money(month.vat)}</td><td>{money(month.grossRevenue)}</td><td>{money(month.collected)}</td><td>{money(month.invoicePending)}</td><td>{Math.round(month.percent)}%</td><td>{month.hoursWorked.toFixed(1)}</td><td>{month.hoursBilled.toFixed(1)}</td><td>{month.correctionCount}</td>
              </tr>)}</tbody>
            </table>
          </div>
          {selectedHistoryMonth && <aside className="finance-month-detail">
            <h3>{selectedHistoryMonth.label} {economicYear.year} · {selectedHistoryMonth.key < financePeriodState.monthKey ? 'Månadsavslut klart' : selectedHistoryMonth.key === financePeriodState.monthKey ? 'Pågående månad' : 'Framtida period'}</h3>
            <div><span>Måluppfyllelse</span><b>{Math.round(selectedHistoryMonth.percent)}%</b><span>Kvar till målet</span><b>{money(selectedHistoryMonth.remaining)}</b><span>Bokföringsrättelser</span><b>{selectedHistoryMonth.correctionCount}</b></div>
            {selectedHistoryMonth.unverifiedReceipts.length > 0 && <p className="fortnox-test-message error">{selectedHistoryMonth.unverifiedReceipts.length} kvitto(n) räknas inte förrän de stämmer med arbetsorderns rader.</p>}
          </aside>}
        </>}
        <p className="finance-note">Fakturering grupperas efter fakturadatum och inbetalningar efter betalningsdatum. Obetalda fakturor visar aktuellt saldo för fakturor som utfärdades den månaden. Rättelser bevaras med tidigare och nya värden i ändringsloggen; inga bokföringsposter tas bort.</p>
      </section>

      <section className="card">
        <h2>Dagens arbeten</h2>
        <p>Öppna Arbetsorder för att se fordon och uppdatera arbeten.</p>
      </section>

      <section className="card fortnox-test-card">
        <div>
          <h2>Fortnox Test</h2>
          <p>
            Comprueba la autenticación mediante una lectura de la información
            de la empresa. Esta acción no crea clientes, artículos, facturas ni
            pagos.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <button className="secondary-button" type="button" onClick={authorizeFortnoxTest} disabled={fortnoxStatus.state === 'loading'}>
            Autorizar Fortnox Test
          </button>
          <button className="secondary-button" type="button" onClick={verifyFortnoxTest} disabled={fortnoxStatus.state === 'loading'}>
            {fortnoxStatus.state === 'loading' ? 'Verificando…' : 'Verificar Fortnox Test'}
          </button>
        </div>

        {fortnoxStatus.message && (
          <p
            className={`fortnox-test-message ${fortnoxStatus.state}`}
            role="status"
          >
            {fortnoxStatus.message}
          </p>
        )}
      </section>
    </>
  );
}
