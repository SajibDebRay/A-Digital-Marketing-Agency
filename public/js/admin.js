(function () {
  'use strict';

  const API = '/admin/api';
  const list = document.getElementById('orders');
  const notice = document.getElementById('notice');
  const filter = document.getElementById('stageFilter');
  const refreshBtn = document.getElementById('refreshBtn');
  let csrfToken = '';
  let orders = [];

  function text(value) { return value == null ? '' : String(value); }
  function money(value) {
    const n = Number(value);
    return '$' + (Number.isFinite(n) ? n.toFixed(2) : '0.00');
  }
  function date(value) {
    if (!value) return '—';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
  }
  function node(tag, className, content) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (content !== undefined) el.textContent = content;
    return el;
  }
  function showNotice(message, type) {
    notice.textContent = message;
    notice.className = 'notice show ' + (type || 'info');
  }
  function clearNotice() {
    notice.textContent = '';
    notice.className = 'notice';
  }
  async function parseResponse(response) {
    let data;
    try { data = await response.json(); } catch (_) { data = null; }
    if (response.status === 401) {
      window.location.assign('/auth/login');
      throw new Error('Your session has expired. Please log in again.');
    }
    if (response.status === 403 && data && data.code === 'ADMIN_REQUIRED') {
      throw new Error('This account does not have administrator access.');
    }
    if (!response.ok || !data || data.success !== true) {
      throw new Error(data && data.message ? data.message : 'The request could not be completed.');
    }
    return data;
  }
  async function initializeSecurity() {
    const response = await fetch(API + '/csrf', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    const data = await parseResponse(response);
    csrfToken = data.csrfToken;
    if (!csrfToken) throw new Error('Could not initialize the dashboard security token.');
  }
  async function apiPost(url, payload) {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(payload),
    });
    return parseResponse(response);
  }
  function updateMetrics(items) {
    document.getElementById('metricAll').textContent = items.length;
    document.getElementById('metricPending').textContent = items.filter(o => o.orderStage === 'pending').length;
    document.getElementById('metricProcessing').textContent = items.filter(o => o.orderStage === 'processing').length;
    document.getElementById('metricDelivered').textContent = items.filter(o => o.orderStage === 'delivered').length;
  }
  function addPair(container, key, value) {
    container.appendChild(node('div', 'k', key));
    container.appendChild(node('div', 'v', text(value) || '—'));
  }
  function addActionButton(container, label, action, group, style) {
    const button = node('button', 'action ' + style, label);
    button.type = 'button';
    button.dataset.orderId = group.orderId;
    button.dataset.action = action;
    button.dataset.group = group.group;
    container.appendChild(button);
  }
  function renderAudit(order, card) {
    if (!Array.isArray(order.auditLog) || !order.auditLog.length) return;
    const details = node('details', 'audit');
    details.appendChild(node('summary', '', 'Administrator activity (' + order.auditLog.length + ')'));
    const ul = node('ul', 'audit-list');
    order.auditLog.slice().reverse().forEach(entry => {
      const parts = [text(entry.action).replace(/_/g, ' '), date(entry.at), text(entry.adminEmail)];
      if (entry.note) parts.push('Note: ' + entry.note);
      ul.appendChild(node('li', '', parts.join(' · ')));
    });
    details.appendChild(ul);
    card.appendChild(details);
  }
  function renderOrder(order) {
    const card = node('article', 'order');
    card.id = 'order-' + order.id;
    card.dataset.orderId = order.id;
    const head = node('div', 'order-head');
    const identity = node('div');
    identity.appendChild(node('div', 'service', order.service));
    identity.appendChild(node('div', 'meta', '#' + order.id + ' · ' + text(order.firstName) + ' ' + text(order.lastName)));
    identity.appendChild(node('div', 'meta', text(order.email) + (order.phone ? ' · ' + order.phone : '')));
    head.appendChild(identity);
    head.appendChild(node('div', 'price', money(order.price)));
    card.appendChild(head);

    const pills = node('div', 'pills');
    pills.appendChild(node('span', 'pill' + (order.paymentStatus === 'confirmed' ? ' green' : ''), 'Payment: ' + text(order.paymentStatus || 'pending')));
    const stageClass = order.orderStage === 'delivered' ? ' green' : (order.orderStage === 'failed' ? ' red' : '');
    pills.appendChild(node('span', 'pill' + stageClass, 'Stage: ' + text(order.orderStage || 'pending')));
    pills.appendChild(node('span', 'pill', 'Payment check: ' + text(order.paymentCheckStatus || 'not_checked')));
    card.appendChild(pills);

    const columns = node('div', 'columns');
    const customer = node('section', 'panel');
    customer.appendChild(node('h3', '', 'Order & payment details'));
    const customerPairs = node('div', 'pairs');
    addPair(customerPairs, 'Placed', date(order.createdAt));
    addPair(customerPairs, 'Last updated', date(order.updatedAt));
    addPair(customerPairs, 'Payment method', order.paymentMethod || 'Skrill');
    addPair(customerPairs, 'Skrill reference', order.skrillReference || 'Not supplied');
    addPair(customerPairs, 'Payment checked', date(order.paymentLastCheckedAt));
    addPair(customerPairs, 'Payment deadline', date(order.paymentDeadline));
    customer.appendChild(customerPairs);
    const service = node('section', 'panel');
    service.appendChild(node('h3', '', 'Customer service details'));
    const pre = node('pre', 'details', JSON.stringify(order.details || {}, null, 2));
    service.appendChild(pre);
    columns.append(customer, service);
    card.appendChild(columns);

    if (Array.isArray(order.pricing && order.pricing.lineItems) && order.pricing.lineItems.length) {
      const breakdown = node('section', 'panel');
      breakdown.style.marginTop = '12px';
      breakdown.appendChild(node('h3', '', 'Server-calculated price breakdown'));
      const breakdownPairs = node('div', 'pairs');
      order.pricing.lineItems.forEach(item => {
        addPair(breakdownPairs, text(item.description) + ' × ' + text(item.quantity), money(Number(item.totalCents) / 100));
      });
      addPair(breakdownPairs, 'Total', money(order.price));
      breakdown.appendChild(breakdownPairs);
      card.appendChild(breakdown);
    }

    if (order.ads) {
      const ads = node('section', 'panel');
      ads.style.marginTop = '12px';
      ads.appendChild(node('h3', '', 'Advertising budget review'));
      const pairs = node('div', 'pairs');
      addPair(pairs, 'Platforms', (order.ads.platforms || []).join(', '));
      addPair(pairs, 'Proposed budget', money(Number(order.ads.proposedBudgetCents || 0) / 100));
      addPair(pairs, 'Budget status', order.ads.budgetApprovalStatus || 'pending');
      ads.appendChild(pairs);
      card.appendChild(ads);
    }

    const actions = node('section', 'actions');
    const noteLabel = node('label', '', 'Internal administrator note (optional, max 1,000 characters)');
    const note = node('textarea');
    note.maxLength = 1000;
    note.id = 'note-' + order.id;
    note.placeholder = 'Add a short internal note for the audit history…';
    actions.append(noteLabel, note);
    const buttons = node('div', 'buttons');
    const group = { orderId: order.id, group: order.orderStage === 'pending' ? 'payment' : 'delivery' };
    if (order.orderStage === 'pending' && order.paymentStatus !== 'confirmed') {
      addActionButton(buttons, 'Confirm Skrill payment', 'confirm', group, 'yes');
      addActionButton(buttons, 'Mark not received', 'not_received', group, 'no');
    } else if (order.orderStage === 'processing' && order.paymentStatus === 'confirmed') {
      addActionButton(buttons, 'Mark delivered', 'delivered', group, 'yes');
      addActionButton(buttons, 'Mark failed', 'failed', group, 'no');
    } else {
      actions.appendChild(node('p', 'meta', 'No further payment or delivery action is available for this order.'));
    }
    actions.appendChild(buttons);
    card.appendChild(actions);
    renderAudit(order, card);
    return card;
  }
  function renderOrders() {
    list.textContent = '';
    const stage = filter.value;
    const visible = stage === 'all' ? orders : orders.filter(order => order.orderStage === stage);
    if (!visible.length) {
      list.appendChild(node('div', 'empty', 'No orders match this filter.'));
      return;
    }
    visible.forEach(order => list.appendChild(renderOrder(order)));
    const requested = new URLSearchParams(window.location.search).get('order');
    if (requested) {
      const selected = document.getElementById('order-' + requested);
      if (selected) {
        selected.classList.add('selected');
        selected.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }
  async function loadOrders() {
    clearNotice();
    refreshBtn.disabled = true;
    list.textContent = '';
    list.appendChild(node('div', 'loading', 'Loading orders…'));
    try {
      const response = await fetch(API + '/orders?stage=all', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
      const data = await parseResponse(response);
      orders = Array.isArray(data.orders) ? data.orders : [];
      updateMetrics(orders);
      renderOrders();
    } catch (error) {
      list.textContent = '';
      list.appendChild(node('div', 'empty', 'Orders could not be loaded.'));
      showNotice(error.message, 'error');
    } finally {
      refreshBtn.disabled = false;
    }
  }
  async function performAction(button) {
    const id = button.dataset.orderId;
    const action = button.dataset.action;
    const group = button.dataset.group;
    const note = document.getElementById('note-' + id);
    const label = button.textContent;
    const endpoint = group === 'payment' ? API + '/orders/' + encodeURIComponent(id) + '/payment' : API + '/orders/' + encodeURIComponent(id) + '/delivery';
    if (!window.confirm('Confirm this order update: ' + label + '?')) return;
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      const result = await apiPost(endpoint, { action: action, note: note ? note.value : '' });
      showNotice(result.message || 'Order updated.', 'info');
      await loadOrders();
    } catch (error) {
      showNotice(error.message, 'error');
      button.disabled = false;
      button.textContent = label;
    }
  }
  list.addEventListener('click', function (event) {
    const button = event.target.closest('button[data-order-id][data-action]');
    if (button) performAction(button);
  });
  filter.addEventListener('change', renderOrders);
  refreshBtn.addEventListener('click', loadOrders);

  async function init() {
    try {
      await initializeSecurity();
      await loadOrders();
    } catch (error) {
      list.textContent = '';
      list.appendChild(node('div', 'empty', 'The administrator dashboard could not be initialized.'));
      showNotice(error.message, 'error');
    }
  }
  init();
})();
