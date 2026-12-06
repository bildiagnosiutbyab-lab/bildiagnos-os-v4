const pairs = [
  ['Översikt','Inicio'],['Verkstadens sammanfattning','Resumen del taller'],['Öppna arbetsorder','Órdenes abiertas'],['Fordon idag','Vehículos hoy'],['Obetalda fakturor','Facturas pendientes'],['Registrerade timmar','Horas registradas'],
  ['Mål denna månad','Meta de este mes'],['Försäljning exkl. moms mot målet 60 000 kr','Facturación sin IVA hacia la meta de 60.000 kr'],['Försäljning exkl. moms','Facturación sin IVA'],['Kvar till målet','Falta para la meta'],['Behövs per dag','Necesario por día'],['Arbete','Trabajo'],['Delar, försäljning','Piezas, venta'],['Delar, inköpskostnad','Piezas, coste'],['Moms','IVA'],['Målet räknas exklusive moms. Moms visas separat och räknas inte som verkstadens intäkt.','La meta se calcula sin IVA. El IVA se muestra aparte y no cuenta como ingreso del taller.'],
  ['Målet räknas utan moms och inkluderar 11 000 kr i hyra.','La meta se calcula sin IVA e incluye 11.000 kr de alquiler.'],['Redigera mål','Editar metas'],['Månadsmål','Meta mensual'],['Ackumulerat','Acumulado'],['Månadsmål utan moms','Meta mensual sin IVA'],['Dagsmål utan moms','Meta diaria sin IVA'],['Spara mål','Guardar metas'],['Dagsmål','Meta diaria'],['Dagens försäljning','Ventas de hoy'],['Fakturerat via fakturor utan moms','Facturado en facturas sin IVA'],['Försäljning via kvitto utan moms','Ventas de recibos sin IVA'],['Kvar till månadsmålet','Falta para la meta mensual'],['Kvar till dagsmålet','Falta para la meta diaria'],['Inbetalt denna månad inkl. moms','Cobrado este mes, IVA incluido'],['Inbetalt idag inkl. moms','Cobrado hoy, IVA incluido'],['Arbete utan moms','Mano de obra sin IVA'],['Reservdelar sålda utan moms','Repuestos vendidos sin IVA'],['Inköpskostnad för reservdelar','Coste de repuestos'],['Moms på fakturor och kvitton','IVA en facturas y recibos'],['Fakturor räknas en gång utan moms. Ett kvitto räknas som försäljning bara när ingen faktura finns för samma order och totalsumman stämmer mot orderraderna. Inbetalda belopp visas separat. Hyran på 11 000 kr ingår redan i månadsmålet.','Las facturas se cuentan una vez sin IVA. Un recibo cuenta como venta solo si no existe factura para la misma orden y el total coincide con sus líneas. El dinero cobrado se muestra aparte. El alquiler de 11.000 kr ya está incluido en la meta mensual.'],['Försäljningen kunde inte uppdateras:','No se pudieron actualizar las ventas:'],['De sparade målen kunde inte läsas in.','No se pudieron cargar las metas guardadas.'],['Målen måste vara större än noll.','Las metas deben ser importes mayores que cero.'],['Sparar målen…','Guardando metas…'],['Spara målen','Guardar metas'],['Sessionen har gått ut. Logga in igen för att spara målen.','La sesión ha caducado. Vuelve a entrar para guardar las metas.'],['Målen har sparats för den här månaden.','Metas guardadas para este mes.'],['kvitto(n) stämmer inte med orderraderna och räknas inte mot målet förrän de har granskats:','recibo(s) no coinciden con las líneas de la orden y no suman a la meta hasta revisarlos:'],
  ['Dagens arbeten','Trabajos de hoy'],['Öppna Arbetsorder för att se fordon och uppdatera arbeten.','Abre Órdenes para ver los vehículos y actualizar los trabajos.'],
  ['Arbetsorder','Órdenes'],['Kunder','Clientes'],['Fordon','Vehículos'],['Reservdelar','Piezas'],['Lager','Inventario'],['Kalender','Calendario'],['Verkstadsystem','Sistema del taller'],
  ['Ny arbetsorder','Nueva orden'],['Kund','Cliente'],['Registreringsnummer','Matrícula'],['Mätarställning','Kilometraje'],['Beställt arbete','Trabajo solicitado'],['Orderstatus','Estado de la orden'],['Spara arbetsorder','Guardar orden'],['Spara ändringar','Guardar cambios'],['Avbryt','Cancelar'],['Ta bort arbetsorder','Eliminar orden'],['Historik','Historial'],['Sök historik via registreringsnummer','Buscar historial por matrícula'],
  ['Ingen historik för detta registreringsnummer.','No hay historial para esta matrícula.'],['Inga avslutade arbetsorder','No hay órdenes cerradas'],['Inga avbrutna arbetsorder','No hay órdenes canceladas'],['Inga öppna eller väntande arbetsorder','No hay órdenes abiertas o pendientes'],
  ['Kunduppgifter, fordon och fakturering','Datos del cliente, vehículos y facturación'],['Namn','Nombre'],['Ny kund','Nuevo cliente'],['Kund sparad','Cliente guardado'],['Ingen kontakt registrerad','Sin contacto registrado'],
  ['Nytt fordon','Nuevo vehículo'],['Ingen beskrivning','Sin descripción'],['Reservdelar och lager','Piezas e inventario'],
  ['Artikelnummer','Número de artículo'],['Beskrivning','Descripción'],['Pris','Precio'],['Pris/h','Precio/h'],['Inköpspris','Coste'],['Antal','Cantidad'],['Rabatt %','Desc. %'],['Spara','Guardar'],['Ta bort','Eliminar'],
  ['Lågt lager','Stock bajo'],['Räkna','Contar'],['Uttag registrerat.','Salida registrada.'],['Påfyllning registrerad.','Entrada registrada.'],['Ta ut flera','Quitar varias'],['Lägg till flera','Añadir varias'],['Räknat antal','Cantidad contada'],['Lagerplats','Ubicación'],['Leverantör','Proveedor'],
  ['Ny bokning','Nueva reserva'],['Idag','Hoy'],['Vecka','Semana'],['Månad','Mes'],
  ['Affärsflöde','Flujo comercial'],['Offert, betalning och dokument','Cotización, cobro y documentos'],['Arbeten i arbetsordern','Trabajos de la orden'],['Reservdelar i arbetsordern','Piezas de la orden'],['Kundoffert','Cotización del cliente'],['Förbered offert','Preparar cotización'],['Uppdatera offert','Actualizar cotización'],['Kunden godkänner','Cliente acepta'],['Kunden avvisar','Cliente rechaza'],['Markera reservdelar som beställda','Marcar piezas pedidas'],['Betalning och kvitto','Cobro y recibo'],['Belopp','Importe'],['Referens','Referencia'],['Bekräfta betalning','Confirmar pago'],['Faktura','Factura'],['Skapa faktura','Crear factura'],['Kundens e-post','Correo cliente'],['Betalningsvillkor','Condiciones de pago'],['Förfallodatum','Fecha de vencimiento'],['Skapa testfaktura i Fortnox Test','Crear factura ficticia en Fortnox Test'],['Skriv ut Fortnox Test-faktura','Imprimir factura Fortnox Test'],
  ['Väntar på godkännande','Pendiente de aprobación'],['Godkänd','Aprobado'],['Beställd','Pedido'],['Offert förberedd','Cotización preparada'],['Utkast','Borrador'],['Avvisad','Rechazado'],['Klar','Terminado'],['I offert','En cotización'],
  ['Öresutjämning','Redondeo'],['Att betala','A pagar'],['Total inkl. moms','Total con IVA'],['Exkl. moms','Sin IVA'],['Moms 25%','IVA 25%'],
  ['Svenska','Sueco'],['Español','Español'],
  ['Ekonomihistorik','Historial económico'],['Månadsavslut sker automatiskt enligt svensk tid. Historiken räknas om vid senare bokföringsrättelser, som finns kvar i ändringsloggen.','El cierre mensual se realiza automáticamente según la hora sueca. El historial se recalcula si hay correcciones posteriores, que permanecen en el registro de cambios.'],['År','Año'],['Visa år','Ver año'],['Fakturering hittills exkl. moms','Facturación anual sin IVA'],['Totalt inkl. moms','Total con IVA'],['Inbetalt under året','Cobrado en el año'],['Obetalda fakturor','Facturas pendientes de cobro'],['Arbetade timmar','Horas trabajadas'],['Fakturerade timmar','Horas facturadas'],['Årsmål','Meta anual'],['Alcanzado','Alcanzado'],['falta','falta'],['Årsjämförelse','Comparativa anual'],['Meta','Meta'],['Resultado','Resultado'],['Månad konsultation','Mes consultado'],['Ändra mål för','Editar metas de'],['Månad','Mes'],['Meta ex IVA','Meta sin IVA'],['Fakturerat ex IVA','Facturado sin IVA'],['Cobrado','Cobrado'],['Facturas pendientes','Facturas pendientes'],['Måluppfyllelse','Cumplimiento de meta'],['Kvar till målet','Falta para la meta'],['Correcciones','Correcciones'],['Månadsavslut klart','Cierre automático completado'],['Pågående månad','Mes en curso'],['Framtida period','Período futuro'],['Bokföringsrättelser','Correcciones contables'],['Fakturering grupperas efter fakturadatum och inbetalningar efter betalningsdatum. Obetalda fakturor visar aktuellt saldo för fakturor som utfärdades den månaden. Rättelser bevaras med tidigare och nya värden i ändringsloggen; inga bokföringsposter tas bort.','La facturación se agrupa por fecha de emisión y los cobros por fecha de pago. Las facturas pendientes muestran el saldo actual de las facturas emitidas ese mes. Las correcciones conservan los valores anterior y nuevo en el registro de cambios; no se elimina ningún asiento.'],['Årsmål utan moms','Meta anual sin IVA'],['Målen måste vara större än noll.','Las metas deben ser importes mayores que cero.'],['januari','enero'],['februari','febrero'],['mars','marzo'],['april','abril'],['maj','mayo'],['juni','junio'],['juli','julio'],['augusti','agosto'],['september','septiembre'],['oktober','octubre'],['november','noviembre'],['december','diciembre'],['jan','ene'],['feb','feb'],['mar','mar'],['apr','abr'],['maj','may'],['jun','jun'],['jul','jul'],['aug','ago'],['sep','sep'],['okt','oct'],['nov','nov'],['dec','dic']
];

const svToEs = new Map(pairs);
const esToSv = new Map(pairs.map(([sv, es]) => [es, sv]));

function translateValue(value, language) {
  if (!value) return value;
  const trimmed = value.trim();
  const map = language === 'es' ? svToEs : esToSv;
  const translated = map.get(trimmed);
  if (!translated) return value;
  const lead = value.match(/^\s*/)?.[0] || '';
  const trail = value.match(/\s*$/)?.[0] || '';
  return lead + translated + trail;
}

export function translateUi(root, language) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest('script,style')) continue;
    node.nodeValue = translateValue(node.nodeValue, language);
  }
  for (const el of root.querySelectorAll?.('input,textarea,button,[title],[aria-label]') || []) {
    for (const attr of ['placeholder','title','aria-label']) {
      const value = el.getAttribute?.(attr);
      if (value) el.setAttribute(attr, translateValue(value, language));
    }
  }
}
