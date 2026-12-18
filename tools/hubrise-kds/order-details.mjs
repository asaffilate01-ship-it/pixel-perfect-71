// Minimal allowlisted HubRise order projection. No addresses, telephone, marketing
// preferences, card details, raw provider payloads or local customer merge.
const text = (value, limit=120) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,limit) : '';
const decimal = value => (typeof value==='number'||typeof value==='string') && /^\d{1,9}(?:\.\d{1,6})?$/.test(String(value)) ? String(value) : null;
const money = value => typeof value==='string' && /^-?\d{1,9}\.\d{2} [A-Z]{3}$/.test(value) ? value : null;
const entries = value => Array.isArray(value) ? value.filter(v=>v && typeof v==='object' && !v.deleted) : [];
const named = row => ({name:text(row.name),ref:text(row.ref)});
const id = value => typeof value==='string' && /^[a-z0-9-]{1,60}$/i.test(value) ? value : null;

export function associatedCustomerId(row) {
  if(row.customer?.anonymised===true)return null;
  if(row.customer && Object.hasOwn(row.customer,'id')){
    const nested=id(row.customer.id);
    if(!nested || (row.customer_id!=null && id(row.customer_id)!==nested))return null;
    return nested;
  }
  return id(row.customer_id);
}

export function orderDetails(row) {
  const deals = Object.entries(row.deals && typeof row.deals==='object' && !Array.isArray(row.deals) ? row.deals : {})
    .filter(([key,v])=>/^[a-z0-9-]{1,60}$/i.test(key)&&v&&typeof v==='object'&&!v.deleted)
    .map(([key,v])=>({key,...named(v)}));
  const items=entries(row.items).map(item=>({
    productName:text(item.product_name),skuName:text(item.sku_name),skuRef:text(item.sku_ref),
    quantity:decimal(item.quantity),price:money(item.price),subtotal:money(item.subtotal),taxRate:decimal(item.tax_rate),
    notes:text(item.customer_notes),dealKey:text(item.deal_line?.deal_key,60),dealLabel:text(item.deal_line?.label),
    options:entries(item.options).map(option=>({group:text(option.option_list_name),...named(option),
      quantity:option.quantity==null?'1':decimal(option.quantity),price:money(option.price),removed:option.removed===true})),
  }));
  return {items,deals,discounts:entries(row.discounts).map(d=>({...named(d),amount:money(d.price_off)})),
    charges:entries(row.charges).map(c=>({...named(c),amount:money(c.price),taxRate:decimal(c.tax_rate)})),
    payments:entries(row.payments).map(p=>({...named(p),amount:money(p.amount),type:text(p.type)})),
    total:money(row.total),paymentDiscrepancy:money(row.payment_discrepancy),
    customerId:associatedCustomerId(row),customerIdentitySource: row.customer && Object.hasOwn(row.customer,"id") && associatedCustomerId(row) ? "hubrise-order-customer" : null,serviceRef:text(row.service_type_ref),sellerNotes:text(row.seller_notes)};
}

export function kitchenLines(details) {
  return details.items.map(item=>{
    const deal=details.deals.find(d=>d.key===item.dealKey);
    const options=item.options.map(o=>[o.group?o.group+':':'',o.removed?'REMOVE':'',o.quantity&&Number(o.quantity)>1?o.quantity+' ×':'',o.name||o.ref||'Unknown option'].filter(Boolean).join(' '));
    return [ (item.quantity===null?'?':Number(item.quantity))+' × '+(item.productName||item.skuRef||'Unknown product'), item.skuName,
      deal && [deal.name||deal.ref,item.dealLabel].filter(Boolean).join(' / '), ...options,item.notes].filter(Boolean).join(' · ');
  });
}

export function financeLines(details) {
  const lines=[];
  for(const [kind,rows] of [['Discount',details.discounts],['Charge',details.charges],['Payment',details.payments]])
    for(const r of rows)lines.push([kind+':',r.name||r.ref||'Unspecified',r.amount??'Amount not supplied'].join(' '));
  if(!details.payments.length)lines.push('Payment information not supplied — check platform');
  if(details.paymentDiscrepancy && !/^0\.00 /.test(details.paymentDiscrepancy))lines.push('Payment discrepancy: '+details.paymentDiscrepancy);
  return lines;
}
