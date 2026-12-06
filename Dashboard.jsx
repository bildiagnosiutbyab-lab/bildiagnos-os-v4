import { useEffect, useState } from 'react';
import PageHeader from './PageHeader.jsx';
import { supabase } from './supabaseClient.js';
import { loadRelationalOrders } from './ordersRepository.js';
import { loadInvoiceStatuses, isOrderActive } from './invoiceStatuses.js';
import { financePeriod, serviceSalesNet, stockholmDate, summarizeFinance } from './financeDashboard.js';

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
  const [financeStatus, setFinanceStatus] = useState('');
  const [financeGoals, setFinanceGoals] = useState({});
  const [goalEditorOpen, setGoalEditorOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState({ monthly: '60000', daily: '4500' });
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
    let active = true;
    const loadFinance = async () => {
      try {
        const period = financePeriod();
        const [invoiceResult, paymentResult] = await Promise.all([
          supabase.from('invoices').select('id,work_order_id,status,issued_at,subtotal,vat_total,total')
            .gte('issued_at', period.monthStart).lt('issued_at', period.nextMonthStart),
          supabase.from('payments').select('id,invoice_id,work_order_id,method,amount,status,receipt_reference,accepted_at,created_at')
            .eq('status', 'accepted').gte('accepted_at', period.monthStart).lt('accepted_at', period.nextMonthStart),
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
  const goalPercent = Math.min(100, Math.max(0, finance.revenue / monthlyGoal * 100));
  const remaining = Math.max(0, monthlyGoal - finance.revenue);
  const dailyPercent = Math.min(100, Math.max(0, finance.dailyRevenue / dailyGoal * 100));
  const dailyRemaining = Math.max(0, dailyGoal - finance.dailyRevenue);
  const money = (value) => new Intl.NumberFormat('sv-SE', { style: 'currency', currency: 'SEK' }).format(Number(value || 0));

  async function saveFinanceGoals(event) {
    event.preventDefault();
    const monthly = Math.round(Number(goalDraft.monthly));
    const daily = Math.round(Number(goalDraft.daily));
    if (!Number.isFinite(monthly) || monthly <= 0 || !Number.isFinite(daily) || daily <= 0) {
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
    const nextGoals = { ...financeGoals, [financePeriodState.monthKey]: { monthly, daily } };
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
            setGoalDraft({ monthly: String(monthlyGoal), daily: String(dailyGoal) });
            setGoalEditorOpen((open) => !open);
            setGoalMessage('');
          }}>Redigera mål</button></div>
        </div>
        <div className="finance-goal-label"><span>Månadsmål <b>{money(monthlyGoal)}</b></span><span>Ackumulerat <b>{money(finance.revenue)}</b></span></div>
        <div className="goal-track" aria-label={`${Math.round(goalPercent)} por ciento de la meta mensual`}><div className="goal-fill" style={{ width: `${goalPercent}%` }} /></div>
        {goalEditorOpen && <form className="finance-goal-editor" onSubmit={saveFinanceGoals}>
          <label>Månadsmål utan moms<input type="number" min="1" step="100" value={goalDraft.monthly} onChange={(event) => setGoalDraft({ ...goalDraft, monthly: event.target.value })} /></label>
          <label>Dagsmål utan moms<input type="number" min="1" step="100" value={goalDraft.daily} onChange={(event) => setGoalDraft({ ...goalDraft, daily: event.target.value })} /></label>
          <button type="submit" className="primary-button" disabled={goalSaveBusy}>{goalSaveBusy ? 'Sparar…' : 'Spara mål'}</button>
        </form>}
        {goalMessage && <p className="finance-note" role="status">{goalMessage}</p>}
        {financeStatus && <p className="fortnox-test-message error" role="alert">{financeStatus}</p>}
        <div className="finance-day-goal">
          <div className="finance-goal-label"><span>Dagsmål <b>{money(dailyGoal)}</b></span><span>Dagens försäljning <b>{money(finance.dailyRevenue)}</b></span></div>
          <div className="goal-track" aria-label={`${Math.round(dailyPercent)} por ciento de la meta diaria`}><div className="goal-fill" style={{ width: `${dailyPercent}%` }} /></div>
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
