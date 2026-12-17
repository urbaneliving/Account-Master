/* Urbane Living dashboard
 * Single-page app. All data lives in the Google Sheet behind the Apps Script
 * API (see apps-script/Code.gs). Open with ?demo=1 to try it with sample data
 * stored only in this browser.
 */
(function () {
  'use strict';

  const CFG = window.AM_CONFIG || {};
  const DEMO = new URLSearchParams(location.search).has('demo');
  const WRITE_ROLES = ['Admin', 'Accountant'];

  function store() {}
  store.get = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  store.set = function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
  store.del = function (k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } };

  const S = {
    token: store.get('am_token'),
    user: null,
    settings: null,
    data: {},
    users: [],
    ui: {},
    tables: {},
    loading: false,
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  const $ = (sel, el) => (el || document).querySelector(sel);
  const $$ = (sel, el) => Array.from((el || document).querySelectorAll(sel));
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => Number(v) || 0;
  const round2 = (v) => Math.round(num(v) * 100) / 100;
  const inr = (v) => (num(v) < 0 ? '−₹' : '₹') + Math.abs(num(v)).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const inrShort = (v) => {
    const a = Math.abs(v);
    if (a >= 1e7) return '₹' + (v / 1e7).toFixed(1).replace(/\.0$/, '') + 'Cr';
    if (a >= 1e5) return '₹' + (v / 1e5).toFixed(1).replace(/\.0$/, '') + 'L';
    if (a >= 1e3) return '₹' + (v / 1e3).toFixed(0) + 'k';
    return '₹' + Math.round(v);
  };
  const pad = (n) => String(n).padStart(2, '0');
  const isoDate = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const today = () => isoDate(new Date());
  const thisMonth = () => today().slice(0, 7);
  const lastMonth = () => addMonths(cycleOf(today()), -1); // salary due now = the cycle that ended last
  // Salary month starts on the 10th: "October" = 10 Oct – 9 Nov (Settings → Company → cycle day).
  const cycleDay = () => Math.min(28, Math.max(0, num(((S.settings || {}).company || {}).cycleDay)));
  function cycleOf(date) {
    const d = new Date(String(date || '').slice(0, 10) + 'T00:00:00');
    if (isNaN(d)) return String(date || '').slice(0, 7);
    if (d.getDate() < cycleDay()) d.setDate(0);
    return isoDate(d).slice(0, 7);
  }
  function cycleRange(month) {
    const cd = cycleDay();
    if (cd <= 1) return { from: month + '-01', to: monthEnd(month) };
    const p2 = (n) => String(n).padStart(2, '0');
    return { from: month + '-' + p2(cd), to: addMonths(month, 1) + '-' + p2(cd - 1) };
  }
  // Money in (not from clients): who and what. Capital, loans and money given back are not income.
  const MONEYIN_FROM = ['Director / owner', 'Employee', 'Vendor / supplier', 'Bank', 'Other'];
  const MONEYIN_TYPES = ['Capital (owner’s money)', 'Loan', 'Advance returned', 'Refund', 'Other income'];
  // Money out that is not a cost of the business
  const MONEYOUT_TYPES = ['Taken by director (drawings)', 'Repaid to director', 'Transfer to own account / cash', 'Loan repaid', 'Other'];
  // the built-in types always stay (the app reads them); the ones added with "+ Add new…" come after
  const typeOpts = (builtIn, key) => () => builtIn.concat(list(key).filter((x) => !builtIn.includes(x)));
  const outToPerson = (t) => t === MONEYOUT_TYPES[0] || t === MONEYOUT_TYPES[1]; // drawings / repaid: a director is chosen
  const outTransfer = (t) => t === MONEYOUT_TYPES[2]; // only the built-in “Transfer to own account / cash” moves money between accounts
  const MONEYIN_INCOME = ['Refund', 'Other income'];
  // directors / owners: their money in the company is an account (given, paid for it, taken), not a salary advance
  const LEDGER_RE = /\b(ceo|coo|cfo|cto|md|director|founder|co-?founder|partner|owner|proprietor|vp|vice president)\b/i;
  const moneyInPerson = (ft) => ft === 'Director / owner' || ft === 'Employee';
  const cycleLabel = (month) => { const r = cycleRange(month); return fmtDate(r.from) + ' – ' + fmtDate(r.to); };
  const rangeTag = (month) => '<span class="badge" title="Salary month">' + esc(cycleLabel(month)) + '</span>';
  const monthOf = (d) => String(d || '').slice(0, 7);
  const addMonths = (m, n) => {
    const d = new Date(m + '-01T00:00:00');
    d.setMonth(d.getMonth() + n);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1);
  };
  const monthEnd = (m) => { const d = new Date(m + '-01T00:00:00'); d.setMonth(d.getMonth() + 1); d.setDate(0); return isoDate(d); };
  const fmtDate = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
  const fmtMonth = (m) => m ? new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : '';
  const fmtStamp = (s) => s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const sum = (arr, k) => arr.reduce((a, r) => a + num(typeof k === 'function' ? k(r) : r[k]), 0);
  const initials = (n) => String(n || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const canWrite = () => S.user && WRITE_ROLES.includes(S.user.role);
  const isAdmin = () => S.user && S.user.role === 'Admin';
  const ACCOUNTS_ROLES = ['Admin', 'Accountant', 'Viewer'];
  const seesAccounts = () => S.user && ACCOUNTS_ROLES.includes(S.user.role);
  // Whose money each entry is: the company's bank / cash, or a director's own bank / credit card.
  const DEF_ACCOUNTS = ['Company bank', 'Abhishek Mishra — own bank', 'Abhishek Mishra — credit card', 'Company cash'];
  const DEF_LISTS = { payAccounts: DEF_ACCOUNTS, moneyInTypes: MONEYIN_TYPES, moneyOutTypes: MONEYOUT_TYPES };
  const list = (k) => (S.settings && S.settings.lists[k]) || DEF_LISTS[k] || [];
  const rows = (t) => S.data[t] || [];
  const byId = (t, id) => rows(t).find((r) => r.id === id);
  const clientName = (id) => { const c = byId('Clients', id); return c ? c.name : ''; };
  const empName = (id) => { const e = byId('Employees', id); return e ? e.name : ''; };
  const userName = (email) => { const u = S.users.find((x) => x.email === email); return u ? u.name : email || ''; };
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const isKmType = (t) => /km/i.test(t || '');
  const inRange = (d, p) => (!p.from || d >= p.from) && (!p.to || d <= p.to);

  function ui(page) {
    if (!S.ui[page]) S.ui[page] = {};
    return S.ui[page];
  }

  const ICONS = {
    dashboard: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
    clients: '<path d="M3 21V8l9-5 9 5v13"/><path d="M9 21v-7h6v7"/>',
    office: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1"/>',
    salary: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="M17 11h5M19.5 8.5v5"/>',
    expenses: '<path d="M4 4h16v16H4z"/><path d="M8 9h8M8 13h8M8 17h5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>',
    estimate: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
    attendance: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    sheet: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    pay: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 21 2M16 7l3 3M19 4l2 2"/>',
  };
  const icon = (n) => '<svg width="16" height="16" style="vertical-align:-3px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[n] || '') + '</svg>';

  function toast(msg, isError) {
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = msg;
    $('#toast-root').appendChild(el);
    setTimeout(() => el.remove(), isError ? 5000 : 2600);
  }

  // ---------------------------------------------------------------------------
  // Periods (Indian financial year: April–March)
  // ---------------------------------------------------------------------------
  const PERIODS = [
    ['this-month', 'This month'], ['last-month', 'Last month'], ['last-3', 'Last 3 months'],
    ['month', 'Choose month…'], ['this-fy', 'This financial year'], ['last-fy', 'Last financial year'], ['all', 'All time'], ['custom', 'Custom range'],
  ];

  function periodRange(st) {
    const p = st.period || 'this-month';
    const m = thisMonth();
    const y = Number(m.slice(0, 4));
    const fyStart = Number(m.slice(5)) >= 4 ? y : y - 1;
    switch (p) {
      case 'this-month': return { from: m + '-01', to: monthEnd(m) };
      case 'last-month': { const lm = addMonths(m, -1); return { from: lm + '-01', to: monthEnd(lm) }; }
      case 'last-3': return { from: addMonths(m, -2) + '-01', to: monthEnd(m) };
      case 'this-fy': return { from: fyStart + '-04-01', to: (fyStart + 1) + '-03-31' };
      case 'last-fy': return { from: (fyStart - 1) + '-04-01', to: fyStart + '-03-31' };
      case 'month': { const pm = st.pmonth || m; return { from: pm + '-01', to: monthEnd(pm) }; }
      case 'custom': return { from: st.from || '', to: st.to || '' };
      default: return { from: '', to: '' };
    }
  }

  function periodControls(page, def) {
    const st = ui(page);
    if (!st.period) st.period = def || 'this-month';
    let h = '<select class="input" data-filter="period" aria-label="Period">' +
      PERIODS.map((p) => '<option value="' + p[0] + '"' + (st.period === p[0] ? ' selected' : '') + '>' + p[1] + '</option>').join('') + '</select>';
    if (st.period === 'month') h += '<input class="input" type="month" data-filter="pmonth" value="' + esc(st.pmonth || thisMonth()) + '" aria-label="Month">';
    if (st.period === 'custom') {
      h += '<input class="input" type="date" data-filter="from" value="' + esc(st.from || '') + '" aria-label="From date">' +
        '<input class="input" type="date" data-filter="to" value="' + esc(st.to || '') + '" aria-label="To date">';
    }
    return h;
  }

  // Filter choices = only the values these entries actually use (with how many), so an unused list item
  // (e.g. a cost type added by mistake) never shows an empty result. The chosen value always stays.
  function usedOpts(list2, key, current) {
    const n = {};
    list2.forEach((r) => { const v = String(r[key] || '').trim(); if (v) n[v] = (n[v] || 0) + 1; });
    if (current && !(current in n)) n[current] = 0;
    return Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b)).map((v) => [v, v + ' (' + n[v] + ')']);
  }
  function selectFilter(page, key, label, options) {
    const v = ui(page)[key] || '';
    return '<select class="input" data-filter="' + key + '" aria-label="' + esc(label) + '"><option value="">' + esc(label) + '</option>' +
      options.map((o) => {
        const val = Array.isArray(o) ? o[0] : o;
        const txt = Array.isArray(o) ? o[1] : o;
        return '<option value="' + esc(val) + '"' + (v === val ? ' selected' : '') + '>' + esc(txt) + '</option>';
      }).join('') + '</select>';
  }

  function searchFilter(page, placeholder) {
    return '<input class="input search" type="search" data-filter="q" placeholder="' + esc(placeholder || 'Search…') + '" value="' + esc(ui(page).q || '') + '">';
  }

  function matchQ(page, ...vals) {
    const q = (ui(page).q || '').trim().toLowerCase();
    if (!q) return true;
    return vals.join(' ').toLowerCase().includes(q);
  }

  // ---------------------------------------------------------------------------
  // Table definitions (keep fields in sync with SCHEMA in apps-script/Code.gs)
  // ---------------------------------------------------------------------------
  const TABLES = {
    Clients: {
      title: 'Client',
      fields: [
        { k: 'name', l: 'Client name', t: 'text', req: true },
        { k: 'phone', l: 'Mobile', t: 'tel' },
        { k: 'email', l: 'Email', t: 'email' },
        { k: 'city', l: 'City / Area', t: 'text' },
        { k: 'siteAddress', l: 'Site address', t: 'textarea', full: true },
        { k: 'projectType', l: 'Project type', t: 'select', list: 'projectTypes' },
        { k: 'workScope', l: 'Work scope', t: 'text', hint: 'e.g. False ceiling + painting' },
        { k: 'estimateRef', l: 'Estimate no.', t: 'text' },
        { k: 'approvedAmount', l: 'Approved estimate (₹)', t: 'money', hint: 'Amount the client approved' },
        { k: 'startDate', l: 'Start date', t: 'date', def: today },
        { k: 'endDate', l: 'Completion date', t: 'date' },
        { k: 'status', l: 'Status', t: 'select', list: 'clientStatus', def: () => 'Ongoing' },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
    },
    ClientWork: {
      title: 'Work entry',
      fields: [
        { k: 'date', l: 'Date', t: 'date', req: true, def: today },
        { k: 'clientId', l: 'Client', t: 'ref', ref: 'Clients', req: true },
        { k: 'costType', l: 'Cost type', t: 'select', list: 'costTypes', req: true, def: () => 'Labour' },
        { k: 'workType', l: 'Work type', t: 'select', list: 'workTypes' },
        { k: 'description', l: 'Description', t: 'text', full: true, hint: 'e.g. Gypsum board 12mm, ceiling labour 2nd floor' },
        { k: 'vendor', l: 'Vendor / Labour contractor', t: 'text' },
        { k: 'billNo', l: 'Bill / Invoice no.', t: 'text' },
        { k: 'qty', l: 'Quantity', t: 'number' },
        { k: 'unit', l: 'Unit', t: 'select', list: 'units' },
        { k: 'rate', l: 'Rate (₹)', t: 'money' },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true, hint: 'Auto = quantity × rate' },
        { k: 'vendorPaid', l: 'Paid to vendor?', t: 'select', opts: ['Paid', 'Unpaid'], def: () => 'Paid' },
        accField('Paid from', (f) => f.get('vendorPaid') !== 'Unpaid'),
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
        { k: 'billFile', l: 'Bill / receipt photo (optional)', t: 'file', full: true },
      ],
      onChange(f, key) {
        if ((key === 'qty' || key === 'rate') && f.get('qty') !== '' && f.get('rate') !== '') {
          f.set('amount', round2(num(f.get('qty')) * num(f.get('rate'))));
        }
      },
    },
    ClientPayments: {
      title: 'Client payment',
      fields: [
        { k: 'date', l: 'Date received', t: 'date', req: true, def: today },
        { k: 'clientId', l: 'Client', t: 'ref', ref: 'Clients', req: true },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'UPI' },
        accField('Received in'),
        { k: 'reference', l: 'Reference / UTR / Cheque no.', t: 'text', full: true },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
    },
    OfficeExpenses: {
      title: 'Office expense',
      fields: [
        { k: 'date', l: 'Date', t: 'date', req: true, def: today },
        { k: 'category', l: 'Category', t: 'select', list: 'officeCategories', req: true },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'Cash' },
        accField('Paid from'),
        { k: 'description', l: 'Description', t: 'text', full: true, hint: 'e.g. October rent, 10 water bottles' },
        { k: 'paidTo', l: 'Paid to', t: 'text' },
        { k: 'billNo', l: 'Bill no.', t: 'text' },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
        { k: 'billFile', l: 'Bill / receipt photo (optional)', t: 'file', full: true },
      ],
    },
    Employees: {
      title: 'Employee',
      fields: [
        { k: 'name', l: 'Full name', t: 'text', req: true },
        { k: 'designation', l: 'Designation', t: 'select', list: 'designations' },
        { k: 'phone', l: 'Mobile', t: 'tel' },
        { k: 'email', l: 'Email', t: 'email' },
        { k: 'joiningDate', l: 'Joining date', t: 'date' },
        { k: 'leavingDate', l: 'Last working day', t: 'date', hint: 'Left the company? No salary after this day — the last month is cut by the days after it (salary ÷ 30 a day), unless you type that month’s payment yourself' },
        { k: 'monthlySalary', l: 'Monthly salary (₹)', t: 'money', req: true, hint: 'Salary went up from a month? Use “Change salary” on the employee’s page — older months keep the old salary' },
        { k: 'perKmRate', l: 'Bike rate per km (₹)', t: 'money', hint: 'Leave blank to use company rate' },
        { k: 'status', l: 'Status', t: 'select', opts: ['Active', 'Inactive'], def: () => 'Active' },
        { k: 'settledTill', l: 'Account clear till', t: 'month', hint: 'Salary, advances and expenses up to this month are settled with the employee — nothing before it is carried on' },
        { k: 'bankDetails', l: 'Bank / UPI details', t: 'textarea', full: true },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
    },
    EmployeeExpenses: {
      title: 'Employee expense',
      fields: [
        { k: 'date', l: 'Date', t: 'date', req: true, def: today },
        { k: 'employeeId', l: 'Employee', t: 'ref', ref: 'Employees', req: true },
        { k: 'expenseType', l: 'Expense type', t: 'select', list: 'expenseTypes', req: true },
        { k: 'clientId', l: 'Client / Site (optional)', t: 'ref', ref: 'Clients' },
        { k: 'fromTo', l: 'From → To / details', t: 'text', full: true, hint: 'e.g. Office → Sector 62 site → Office, or what was bought' },
        { k: 'km', l: 'Distance (km)', t: 'number', show: (f) => isKmType(f.get('expenseType')) },
        { k: 'rate', l: 'Rate per km (₹)', t: 'money', show: (f) => isKmType(f.get('expenseType')) },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true, readonly: (f) => isKmType(f.get('expenseType')) },
        { k: 'salaryMonth', l: 'Add to salary of', t: 'month', req: true, def: thisMonth, hint: 'Set from the date (10th–9th). Change it to put this in another month.' },
        { k: 'officeCategory', l: 'Bought for the office? Office category', t: 'select', list: 'officeCategories', hint: 'Choose a category if this was bought for the office (milk, stationery…). It then also shows under Office expenses.', show: (f) => !isKmType(f.get('expenseType')) },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
        { k: 'billFile', l: 'Bill / receipt photo (optional)', t: 'file', full: true },
      ],
      onChange(f, key) {
        const km = isKmType(f.get('expenseType'));
        if (km && (key === 'expenseType' || key === 'employeeId' || key === '__init') && f.get('rate') === '') {
          const e = byId('Employees', f.get('employeeId'));
          f.set('rate', num(e && e.perKmRate) || num(S.settings.company.perKmRate));
        }
        if (km) f.set('amount', round2(num(f.get('km')) * num(f.get('rate'))));
        monthFromDate(f, key);
      },
      beforeSave(r) {
        if (!isKmType(r.expenseType)) { r.km = ''; r.rate = ''; }
        if (!r.salaryMonth) r.salaryMonth = cycleOf(r.date);
      },
    },
    SalaryAdvances: {
      title: 'Salary advance',
      fields: [
        { k: 'date', l: 'Date given', t: 'date', req: true, def: today },
        { k: 'employeeId', l: 'Employee', t: 'ref', ref: 'Employees', req: true },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'Cash' },
        accField('Paid from'),
        { k: 'salaryMonth', l: 'Deduct from salary of', t: 'month', req: true, def: thisMonth, hint: 'Set from the date (10th–9th). Change it to deduct it from another month.' },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
      onChange(f, key) { monthFromDate(f, key); },
      beforeSave(r) { if (!r.salaryMonth) r.salaryMonth = cycleOf(r.date); },
    },
    // Money in from anyone but a client (clients pay on their own page).
    MoneyIn: {
      title: 'Money received',
      fields: [
        { k: 'date', l: 'Date received', t: 'date', req: true, def: today },
        { k: 'fromType', l: 'Received from', t: 'select', opts: MONEYIN_FROM, req: true, def: () => MONEYIN_FROM[0] },
        { k: 'employeeId', l: 'Person', t: 'ref', ref: 'Employees', show: (f) => moneyInPerson(f.get('fromType')), hint: 'Directors / owners and staff in Employees & salary' },
        { k: 'fromName', l: 'Name', t: 'text', show: (f) => !moneyInPerson(f.get('fromType')) || (/Director/.test(f.get('fromType')) && !f.get('employeeId')), hint: 'Director / owner not in the list above? Write the name here. Else: the vendor, bank or person' },
        { k: 'type', l: 'What is it?', t: 'select', list: 'moneyInTypes', opts: typeOpts(MONEYIN_TYPES, 'moneyInTypes'), req: true, def: () => MONEYIN_TYPES[0] },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'Bank Transfer' },
        accField('Received in'),
        { k: 'reference', l: 'Reference / UTR / Cheque no.', t: 'text' },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
      onChange(f, key) {
        if (key === 'fromType' || key === '__init') {
          const ft = f.get('fromType');
          if (ft === 'Employee' && !f.touched('type') && f.isNew) f.set('type', 'Advance returned');
          if (/Director/.test(ft) && !f.touched('type') && f.isNew) f.set('type', MONEYIN_TYPES[0]);
        }
      },
      beforeSave(r) {
        if (/Director/.test(r.fromType) && !r.employeeId) {
          if (!String(r.fromName || '').trim()) throw new Error('Choose the person, or write the name');
        } else if (moneyInPerson(r.fromType)) {
          if (!r.employeeId) throw new Error('Choose the person');
          r.fromName = empName(r.employeeId);
        } else {
          r.employeeId = '';
          if (!String(r.fromName || '').trim()) throw new Error('Write the name');
        }
        if (r.type === 'Advance returned' && r.fromType !== 'Employee') throw new Error('“Advance returned” is for an employee');
      },
    },
    // Money out that is not a cost: a director takes money / is paid back, a loan is repaid, money moves to own account / cash.
    MoneyOut: {
      title: 'Money paid out',
      fields: [
        { k: 'date', l: 'Date', t: 'date', req: true, def: today },
        { k: 'type', l: 'What is it?', t: 'select', list: 'moneyOutTypes', opts: typeOpts(MONEYOUT_TYPES, 'moneyOutTypes'), req: true, def: () => MONEYOUT_TYPES[0] },
        { k: 'employeeId', l: 'Director / owner', t: 'ref', ref: 'Employees', show: (f) => outToPerson(f.get('type')), hint: 'Shows in their “Account with the company” as taken from the company' },
        { k: 'toAccount', l: 'To account', t: 'select', list: 'payAccounts', opts: accOptions, show: (f) => outTransfer(f.get('type')), hint: 'e.g. cash taken out of the company bank → Company cash' },
        { k: 'toName', l: 'Paid to (name)', t: 'text', show: (f) => !outToPerson(f.get('type')) && !outTransfer(f.get('type')) },
        { k: 'amount', l: 'Amount (₹)', t: 'money', req: true },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'UPI' },
        accField('Paid from'),
        { k: 'reference', l: 'Reference / UTR / Cheque no.', t: 'text' },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
      beforeSave(r) {
        if (outToPerson(r.type)) {
          if (!r.employeeId) throw new Error('Choose the director / owner');
          r.toName = empName(r.employeeId); r.toAccount = '';
        } else if (outTransfer(r.type)) {
          if (!r.toAccount) throw new Error('Choose the account the money went to');
          if (r.toAccount === r.account) throw new Error('“Paid from” and “To account” are the same');
          r.employeeId = ''; r.toName = r.toAccount;
        } else {
          r.employeeId = ''; r.toAccount = '';
          if (!String(r.toName || '').trim()) throw new Error('Write who it was paid to');
        }
      },
    },
    // Conveyance / expense money given to an employee: it pays off their expenses, not their salary.
    ExpensePayments: {
      title: 'Paid expense',
      fields: [
        { k: 'date', l: 'Paid on', t: 'date', req: true, def: today },
        { k: 'employeeId', l: 'Employee', t: 'ref', ref: 'Employees', req: true },
        { k: 'amount', l: 'Amount paid (₹)', t: 'money', req: true, hint: 'Conveyance / expenses paid to the employee' },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'UPI' },
        accField('Paid from'),
        { k: 'salaryMonth', l: 'Pays expenses of', t: 'month', req: true, def: () => addMonths(thisMonth(), -1), hint: 'Paid in November = October’s expenses. Anything paid beyond them is kept for the next expenses.' },
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
      onChange(f, key) {
        if (f.get('date') && !f.touched('salaryMonth') && (f.isNew || key === 'date') && key !== '__init') f.set('salaryMonth', addMonths(f.get('date').slice(0, 7), -1));
      },
      beforeSave(r) { if (!r.salaryMonth) r.salaryMonth = addMonths(String(r.date).slice(0, 7), -1); },
    },
    SalaryPayments: {
      title: 'Salary payment',
      fields: [
        { k: 'salaryMonth', l: 'Salary month', t: 'month', req: true, readonly: () => true },
        { k: 'employeeId', l: 'Employee', t: 'ref', ref: 'Employees', req: true, readonly: () => true },
        { k: 'baseSalary', l: 'Base salary (₹)', t: 'money' },
        { k: 'expenses', l: '+ Expenses (₹)', t: 'money', readonly: () => true, show: (f) => num(f.get('expenses')) !== 0, hint: 'Expenses are paid with “Paid expense”' },
        { k: 'advances', l: '− Advances (₹)', t: 'money', readonly: () => true, hint: 'Includes anything taken beyond last month’s salary' },
        { k: 'deduction', l: '− Other deduction (₹)', t: 'money', hint: 'Leave / late / other' },
        { k: 'bonus', l: '+ Bonus / incentive (₹)', t: 'money' },
        { k: 'netPayable', l: 'Net payable (₹)', t: 'money', readonly: () => true },
        { k: 'paidAmount', l: 'Amount paid (₹)', t: 'money', req: true },
        { k: 'paidDate', l: 'Paid on', t: 'date', req: true, def: today },
        { k: 'mode', l: 'Payment mode', t: 'select', list: 'paymentModes', def: () => 'Bank Transfer' },
        accField('Paid from'),
        { k: 'notes', l: 'Notes', t: 'textarea', full: true },
      ],
      onChange(f, key) {
        const net = round2(num(f.get('baseSalary')) + num(f.get('expenses')) - num(f.get('advances')) - num(f.get('deduction')) + num(f.get('bonus')));
        f.set('netPayable', net);
        if (!f.touched('paidAmount') && (key !== '__init' || f.get('paidAmount') === '')) f.set('paidAmount', net);
      },
    },
  };

  // ---------------------------------------------------------------------------
  // Calculations
  // ---------------------------------------------------------------------------
  // How a payment was made, read from the entry (Day Book lines say "Payment to UPI …", "NEFT", "Cash").
  function payMode(r) {
    if (r.mode) return /bank|neft|rtgs|imps/i.test(r.mode) ? 'Bank (NEFT/RTGS/IMPS)' : r.mode;
    const t = [r.description, r.reference, r.notes].join(' ');
    return /credit card/i.test(t) ? 'Card' : /\bupi\b|@/i.test(t) ? 'UPI' : /neft|rtgs|imps|bank/i.test(t) ? 'Bank (NEFT/RTGS/IMPS)' : /cash/i.test(t) ? 'Cash' : 'Not stated';
  }
  // Who was paid: the vendor, else the name after "Payment to UPI/NEFT/…" in the entry.
  function payee(w) {
    const raw = w.vendor || ((String(w.description || '').match(/(?:payment(?:\s+made)?|paid)\s+to\s+(?:upi|neft|imps|rtgs|cash|bank)?\s*([^—|(\n]+)/i) || [])[1]) || String(w.description || '').split(/[—|(]/)[0];
    const STOP = ['for', 'site', 'ji', 'sir', 'material', 'materials', 'advance', 'adv', 'payment', 'paid', 'to', 'the', 'of', 'and'];
    const words = [];
    for (const x of String(raw).replace(/[&,.]/g, ' ').split(/\s+/).filter(Boolean)) {
      const lw = x.toLowerCase();
      if (STOP.includes(lw) || /\d/.test(x) || (words.length && /^(dwarka|noida|delhi|mohit|mridul|sector)$/.test(lw))) break;
      words.push(lw.charAt(0).toUpperCase() + lw.slice(1));
      if (words.length === 3) break;
    }
    return words.join(' ') || w.costType || 'Other';
  }
  // Every payment made to an employee for one salary month (from the Day Book).
  function paymentsTable(id, lines, month) {
    const list = lines.filter((x) => x.salaryMonth === month);
    return '<h2 style="margin:8px 0 10px">Payments for ' + esc(fmtMonth(month)) + ' salary</h2><div class="card" style="margin-bottom:16px">' + dataTable(id, [
      { k: 'date', l: 'Paid on', f: (x) => esc(fmtDate(x.date)), csv: (x) => x.date },
      { k: 'note', l: 'Details', primary: true, v: (x) => x.note, f: (x) => esc(x.note || 'Salary') + (/convey|convay|travel|fuel|petrol/i.test(x.note) ? ' <span class="badge">Conveyance</span>' : '') },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (x) => x.amount, f: (x) => inr(x.amount) },
      { k: 'month', l: 'Counts in', v: (x) => x.salaryMonth, f: (x) => (canWrite() && x.ref ? '<input class="input" type="month" style="width:150px" value="' + esc(x.salaryMonth) + '" data-pay-month="' + esc(x.ref) + '" title="Move this payment to another salary month">' + (x.manual ? '<div class="cell-sub">set by hand · <a href="#" data-act="pay-month-auto" data-ref="' + esc(x.ref) + '">automatic</a></div>' : '') : esc(fmtMonth(x.salaryMonth))) },
    ], list, { sort: { k: 'date', dir: 'desc' }, empty: 'No payment for this month in the Day Book yet' }) + '</div>';
  }

  // Everything marked ❓ (by a person or found by the dashboard), with where to fix it.
  function toCheckCard() {
    if (!canWrite()) return '';
    const keys = Object.keys(Object.assign({}, S.autoDoubts || {}, S.doubts || {})).filter((k) => ((S.doubts || {})[k] || {}).note !== '✓');
    if (!keys.length) return '';
    const T = [['ClientWork', 'Site cost', (r) => '#/clients/' + encodeURIComponent(r.clientId), (r) => clientName(r.clientId) + ' · ' + (r.description || '')],
      ['ClientPayments', 'Client payment', (r) => '#/clients/' + encodeURIComponent(r.clientId), (r) => clientName(r.clientId)],
      ['MoneyIn', 'Money in', () => '#/moneyin', (r) => (r.fromName || '') + ' · ' + r.type],
      ['MoneyOut', 'Money out', () => '#/moneyin', (r) => (r.toName || '') + ' · ' + r.type],
      ['OfficeExpenses', 'Office expense', () => '#/office', (r) => [r.category, r.description].filter(Boolean).join(' · ')],
      ['SalaryAdvances', 'Advance', (r) => '#/employees/' + encodeURIComponent(r.employeeId), (r) => empName(r.employeeId)],
      ['SalaryPayments', 'Salary paid', (r) => '#/employees/' + encodeURIComponent(r.employeeId), (r) => empName(r.employeeId) + ' · ' + fmtMonth(r.salaryMonth)],
      ['ExpensePayments', 'Paid expense', (r) => '#/employees/' + encodeURIComponent(r.employeeId), (r) => empName(r.employeeId)],
      ['EmployeeExpenses', 'Expense', (r) => '#/employees/' + encodeURIComponent(r.employeeId), (r) => empName(r.employeeId) + ' · ' + (r.fromTo || r.expenseType || '')]];
    const items = [];
    T.forEach(([t, label, href, what]) => rows(t).forEach((r) => {
      const d = doubtOf(r);
      if (d && keys.includes(d.key) && !items.some((x) => x.key === d.key)) items.push({ key: d.key, date: r.date || r.paidDate, amount: num(r.amount || r.paidAmount), label, href: href(r), what: what(r), note: d.note, manual: d.manual });
    }));
    // Day Book lines that made no record (e.g. a date typed wrong) still show
    keys.filter((k) => !items.some((x) => x.key === k)).forEach((k) => { const note = ((S.doubts || {})[k] || {}).note || (S.autoDoubts || {})[k]; items.push({ key: k, date: '', amount: 0, label: 'Day Book line', href: '#/sheet', what: k, note }); });
    if (!items.length) return '';
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return '<div class="card" style="margin-bottom:16px;border-color:var(--warn)"><div class="card-head"><h2>❓ To check (' + items.length + ')</h2></div><div class="card-body"><ul style="margin:0;padding-left:18px">' +
      items.slice(0, 30).map((x) => '<li style="margin-bottom:6px"><a href="' + x.href + '"><b>' + (x.date ? esc(fmtDate(x.date)) + ' · ' : '') + (x.amount ? inr(x.amount) + ' · ' : '') + esc(x.label) + '</b></a> — ' + esc(String(x.what).slice(0, 60)) +
        '<div class="cell-sub" style="color:var(--warn)">❓ ' + esc(x.note) + (x.manual ? '' : ' (found by the dashboard)') + '</div></li>').join('') + '</ul>' +
      '<p class="small muted" style="margin-bottom:0">Click ❓ next to any entry to mark it or clear it. Wrong dates: correct them in Sheet data → Day Book, then Sync now.</p></div></div>';
  }

  function approvalsCard() {
    const list = S.pendingApprovals || [];
    if (!S.approver || !list.length) return '';
    return '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>Waiting for your approval (' + list.length + ')</h2></div>' + dataTable('approvals', [
      { k: 'kind', l: 'What', primary: true, f: (x) => '<b>' + esc(x.kind) + '</b> · ' + esc(x.name) + (x.notes ? '<div class="cell-sub">' + esc(x.notes) + '</div>' : '') },
      { k: 'client', l: 'Client', f: (x) => esc(x.client) },
      { k: 'by', l: 'From', f: (x) => esc(userName(x.by)) + '<div class="cell-sub">' + esc(fmtStamp(x.at)) + '</div>' },
      { k: 'open', l: '', f: (x) => '<a class="btn sm primary" href="' + (x.type === 'estimate' ? '#/estimates/' + encodeURIComponent(x.id) : '#/clients/' + encodeURIComponent(x.clientId)) + '">Open & decide</a>' },
    ], list, { sort: { k: 'by', dir: 'asc' } }) + '</div>';
  }

  async function movePayMonth(ref, month, el) {
    if (el) el.disabled = true;
    try {
      await api('setPayMonth', { ref: ref, month: month || '' });
      await loadAll();
      toast(month ? 'Payment moved to ' + fmtMonth(month) + ' salary' : 'Payment back to its automatic month');
      renderPage();
    } catch (err) { toast(err.message, true); if (el) el.disabled = false; }
  }

  function moneyFlowHtml(s) {
    const group = (arr, key, amt) => { const o = {}; arr.forEach((r) => { const k = key(r); o[k] = (o[k] || 0) + num(r[amt || 'amount']); }); return Object.keys(o).map((k) => [k, o[k]]).sort((a, b) => b[1] - a[1]); };
    const bar = (rowsArr, total, cls) => rowsArr.map((r) => '<div class="flow-row"><span>' + esc(r[0]) + '</span><span class="num ' + (cls || '') + '">' + inr(r[1]) + '</span><div class="flow-bar"><i style="width:' + (total ? Math.max(2, Math.round(r[1] / total * 100)) : 0) + '%"></i></div></div>').join('') || '<div class="small muted">Nothing yet</div>';
    const inMode = group(s.pays, payMode);
    const outType = group(s.work, (w) => w.costType || 'Other');
    const outMode = group(s.work, payMode);
    const outWho = group(s.work, payee).slice(0, 8);
    return '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>Money flow</h2><span class="badge ' + (s.received - s.cost >= 0 ? 'good' : 'bad') + '">Received − spent: ' + inr(s.received - s.cost) + '</span></div><div class="card-body flow-grid">' +
      '<div><h3>Money in · ' + inr(s.received) + '</h3><div class="small muted" style="margin-bottom:6px">How the client paid</div>' + bar(inMode, s.received, 'pos') + '</div>' +
      '<div><h3>Money out · ' + inr(s.cost) + '</h3><div class="small muted" style="margin-bottom:6px">On what</div>' + bar(outType, s.cost, 'neg') +
      '<div class="small muted" style="margin:10px 0 6px">How it was paid</div>' + bar(outMode, s.cost, 'neg') + '</div>' +
      '<div><h3>Paid to (top ' + outWho.length + ')</h3><div class="small muted" style="margin-bottom:6px">Labour, vendors and shops</div>' + bar(outWho, s.cost, 'neg') + '</div>' +
      '</div></div>';
  }

  function clientStats(c) {
    const work = rows('ClientWork').filter((w) => w.clientId === c.id);
    const pays = rows('ClientPayments').filter((p) => p.clientId === c.id);
    const labour = sum(work.filter((w) => w.costType === 'Labour'), 'amount');
    const material = sum(work.filter((w) => w.costType === 'Material'), 'amount');
    const cost = sum(work, 'amount');
    const received = sum(pays, 'amount');
    const approved = num(c.approvedAmount);
    return {
      work, pays, labour, material, other: cost - labour - material, cost, received, approved,
      // no approved amount yet: nothing can be "due", and the margin is on the money received so far
      due: approved ? approved - received : 0, margin: (approved || received) - cost, cash: received - cost,
      unpaidVendor: sum(work.filter((w) => w.vendorPaid === 'Unpaid'), 'amount'),
    };
  }

  // Leave days of one month (approved leaves; a range is split across months).
  function leaveDaysIn(leaves, month) {
    let n = 0;
    (leaves || []).forEach((l) => {
      if (l.type === 'Half day') { if (cycleOf(l.fromDate) === month) n += 0.5; return; }
      const d = new Date(l.fromDate + 'T00:00:00'); const end = new Date((l.toDate || l.fromDate) + 'T00:00:00');
      for (let i = 0; d <= end && i < 62; i++) { if (cycleOf(isoDate(d)) === month) n++; d.setDate(d.getDate() + 1); }
    });
    return n;
  }
  // Paid from / received in: which bank, card or cash. The last one chosen is offered next time.
  function accField(l, show) {
    return { k: 'account', l: l, t: 'select', list: 'payAccounts', opts: accOptions, def: lastAccount, show: show, hint: 'Whose money: the company’s bank / cash, or a director’s own bank / credit card (the company then owes them)' };
  }
  // the company's accounts + every director's / owner's own bank, card and pocket (paid by them = in their profile)
  function accOptions() {
    const out = list('payAccounts').slice();
    rows('Employees').filter((e) => e.status !== 'Inactive' && LEDGER_RE.test(e.designation || '')).forEach((e) => {
      const n = String(e.name || '').trim();
      const first = n.split(/\s+/)[0].toLowerCase();
      if (first.length < 3) return;
      ['own bank', 'credit card', 'own cash'].forEach((k) => {
        const kw = k === 'own bank' ? /bank/i : k === 'credit card' ? /card/i : /cash|pocket/i;
        if (!out.some((a) => a.toLowerCase().includes(first) && kw.test(a))) out.push(n + ' — ' + k);
      });
    });
    return out;
  }
  function lastAccount() { const a = accOptions(); const v = store.get('am_account'); return a.includes(v) ? v : (a[0] || ''); }
  function accountOf(r) { return r.account || list('payAccounts')[0] || 'Company bank'; }
  const isCompanyAcc = (a) => !a || /^company\b/i.test(a);

  // Salary changes month by month: [{ from: '' | 'YYYY-MM', salary }], '' = from joining.
  function salaryHist(emp) {
    let h = [];
    try { h = JSON.parse(emp.salaryHistory || '[]'); } catch (e) { h = []; }
    if (!Array.isArray(h)) return [];
    return h.filter((x) => x && /^(\d{4}-\d{2})?$/.test(x.from || '')).map((x) => ({ from: x.from || '', salary: num(x.salary) })).sort((a, b) => a.from.localeCompare(b.from));
  }
  function salaryAt(emp, m) {
    const h = salaryHist(emp);
    if (!h.length) return num(emp.monthlySalary);
    let v = h[0].salary;
    h.forEach((x) => { if (!x.from || x.from <= m) v = x.salary; });
    return v;
  }

  // Salary of one work month. Work done in October is paid in November, and
  // October's expenses, advances and leaves all count in October's salary.
  // If the accountant's Salary Sheet has that month, its salary and absent /
  // part-month cut are used, so the numbers match the sheet.
  function calcSalary(emp, month, src) {
    const exp = src.exp.filter((x) => x.salaryMonth === month);
    const adv = src.adv.filter((x) => x.salaryMonth === month);
    const pay = src.pays.find((x) => x.salaryMonth === month);
    const key = String(emp.name || '').trim().split(/\s+/)[0].toLowerCase();
    const sheet = ((src.sheet || {})[month] || {})[key] || null;
    // The accountant's Salary Sheet of this month lists everyone paid that month: not on it (and no payment) = no salary
    const monthSheet = (src.sheet || {})[month];
    // no Salary Sheet for this older month: the next Salary Sheet decides — not on it either = not on the payroll yet
    const nextSheet = monthSheet ? null : Object.keys(src.sheet || {}).filter((mm) => mm > month && Object.keys(src.sheet[mm] || {}).length >= 3).sort()[0];
    // left the company: no salary for a salary month that starts after the last working day
    const lastDay = /^\d{4}-\d{2}-\d{2}$/.test(String(emp.leavingDate || '')) ? emp.leavingDate : '';
    const afterLeft = !!lastDay && !sheet && !pay && cycleRange(month).from > lastDay;
    const offSheet = afterLeft || (!sheet && !pay && ((monthSheet && Object.keys(monthSheet).length >= 3) || (nextSheet && !src.sheet[nextSheet][key])));
    // no Salary Sheet for this month: a salary typed with the payment, else (for older months) the salary
    // of the next Salary Sheet month — a later raise must not change older months — else today's salary
    const sheetMonths = Object.keys(src.sheet || {}).filter((mm) => (src.sheet[mm] || {})[key]).sort();
    const near = sheetMonths.find((mm) => mm > month); // months after the last Salary Sheet use today's salary
    const typedBase = pay && !/\[daybook\]/.test(pay.notes || '') && num(pay.baseSalary);
    const base = offSheet ? 0 : sheet ? num(sheet.salary) : typedBase ? num(pay.baseSalary) : salaryHist(emp).length ? salaryAt(emp, month) : near ? num(src.sheet[near][key].salary) : pay && num(pay.baseSalary) ? num(pay.baseSalary) : num(emp.monthlySalary);
    const leaveDays = leaveDaysIn(src.leaves, month);
    const sheetAbsent = sheet ? num(sheet.absent) : 0;
    const absentDays = Math.max(sheetAbsent, leaveDays);
    // Salary Sheet cut (absent / part month) + approved leaves the sheet doesn't have yet, at salary ÷ 30 per day.
    let leaveCut = Math.round(base / 30 * Math.max(0, leaveDays - sheetAbsent));
    if (sheet && sheet.pay !== null && sheet.pay !== undefined) leaveCut += Math.max(0, round2(num(sheet.salary) - num(sheet.advance) - num(sheet.pay)));
    else leaveCut = Math.round(base / 30 * absentDays);
    // joined during this salary month (no Salary Sheet line for it): the days before joining are not paid, at salary ÷ 30 a day
    let joinDays = 0;
    const cr = cycleRange(month);
    if (!sheet && emp.joiningDate && emp.joiningDate > cr.from && emp.joiningDate <= cr.to) {
      joinDays = Math.min(30, Math.round((new Date(emp.joiningDate + 'T00:00:00') - new Date(cr.from + 'T00:00:00')) / 864e5));
      leaveCut += Math.round(base / 30 * joinDays);
    }
    // left during this salary month (no Salary Sheet line, no payment typed yet): the days after the last working day are not paid
    let leftDays = 0;
    if (!sheet && !pay && lastDay && lastDay >= cr.from && lastDay < cr.to) {
      leftDays = Math.max(0, Math.min(30 - joinDays, Math.round((new Date(cr.to + 'T00:00:00') - new Date(lastDay + 'T00:00:00')) / 864e5)));
      leaveCut += Math.round(base / 30 * leftDays);
    }
    const manual = pay ? num(pay.deduction) : 0;
    const deduction = manual || leaveCut;
    const expenses = sum(exp, 'amount');
    // an advance the employee gave back (Money in) lowers the advances of the salary month of that date
    const ret = (src.ret || []).filter((x) => cycleOf(x.date) === month);
    const returned = round2(sum(ret, 'amount'));
    const advances = round2(sum(adv, 'amount') - returned);
    const bonus = pay ? num(pay.bonus) : 0;
    const net = round2(base + expenses - advances - deduction + bonus);
    const paid = pay ? num(pay.paidAmount) : 0;
    return { emp, month, exp, adv, ret, returned, pay, base, offSheet, offBefore: offSheet && !monthSheet ? nextSheet : '', expenses, advances, deduction, leaveDays, absentDays, joinDays, leftDays, lastDay, afterLeft, leaveCut: manual ? 0 : leaveCut, fromSheet: !!sheet, bonus, net, paid, balance: round2(net - paid) };
  }
  // Month-wise: the salary month is always the month of the date. When the form
  // is opened from a past month's page, the date starts in that month.
  function monthFromDate(f, key) {
    if (key === '__init' && f.isNew) {
      const want = f.get('salaryMonth');
      if (want && want < cycleOf(today()) && cycleOf(f.get('date')) !== want) { const end = cycleRange(want).to; f.set('date', end < today() ? end : today()); }
    }
    // follows the date until the month is changed by hand (an existing entry keeps its month)
    if (f.get('date') && !f.touched('salaryMonth') && (f.isNew || key === 'date')) f.set('salaryMonth', cycleOf(f.get('date')));
  }

  // Salary and expenses are two running accounts, month after month:
  //  salary   = base − advances − leave + bonus − what was taken beyond last month's salary; paid by salary payments
  //  expenses = still due from before + this month's expenses − “Paid expense” (conveyance) payments
  // A salary payment beyond the salary pays the expenses (old months paid both together). Once a later month
  // exists, a month's left-over expenses and anything taken beyond its salary move on to the next month.
  function salaryWithCarry(emp, month, src) {
    const cur = cycleOf(today());
    const used = [].concat(src.exp, src.adv, src.pays, src.exppays || [], (src.ret || []).map((x) => ({ salaryMonth: cycleOf(x.date) }))).map((x) => x.salaryMonth).filter((m) => /^\d{4}-\d{2}$/.test(m || '')).sort();
    let start = addMonths(month, -18);
    if (used.length && used[0] > start) start = used[0];
    if (start > month) start = month;
    let expPrev = 0, overPrev = 0, prevM = '';
    for (let m = start; ; m = addMonths(m, 1)) {
      const s = calcSalary(emp, m, src);
      s.expPays = (src.exppays || []).filter((x) => x.salaryMonth === m);
      s.expPaid = round2(sum(s.expPays, 'amount'));
      s.carryIn = expPrev; s.carryFrom = prevM;
      s.overIn = overPrev; s.overFrom = prevM;
      s.salaryPart = round2(s.base - s.advances - s.deduction + s.bonus - s.overIn);
      s.expDue = round2(s.expenses + s.carryIn - s.expPaid);
      s.net = round2(s.salaryPart + s.expDue);
      // a salary payment beyond the salary pays the expenses
      s.paidToExp = s.paid > 0 && s.expDue > 0 ? Math.max(0, Math.min(s.expDue, round2(s.paid - Math.max(0, s.salaryPart)))) : 0;
      s.balance = round2(s.net - s.paid);
      s.carryOut = 0; s.overOut = 0;
      if (emp.settledTill && m <= emp.settledTill) {
        // settled with the employee up to here: nothing is due and nothing moves on
        s.cleared = emp.settledTill; s.balance = 0; expPrev = 0; overPrev = 0;
      } else if (m < cur) {
        let expLeft = round2(s.expDue - s.paidToExp);
        let salLeft = round2(s.salaryPart - (s.paid - s.paidToExp));
        // more taken than the salary while expenses are due: one settles the other
        if (salLeft < -0.5 && expLeft > 0.5) { s.setOff = Math.min(expLeft, -salLeft); expLeft = round2(expLeft - s.setOff); salLeft = round2(salLeft + s.setOff); }
        // paid for expenses older than anything recorded in the dashboard: settled, not carried on
        const anyExp = src.exp.some((x) => x.salaryMonth && x.salaryMonth <= m);
        if (expLeft < -0.5 && !anyExp) { s.oldExpPaid = round2(-expLeft); s.balance = round2(s.balance - expLeft); }
        else if (Math.abs(expLeft) > 0.5) { s.carryOut = expLeft; s.carryTo = addMonths(m, 1); s.balance = round2(s.balance - expLeft); }
        if (salLeft < -0.5) { s.overOut = round2(-salLeft); s.overTo = addMonths(m, 1); s.balance = round2(s.balance + s.overOut); }
        expPrev = s.carryOut; overPrev = s.overOut;
      } else { expPrev = 0; overPrev = 0; }
      prevM = m;
      if (m >= month) return s;
    }
  }
  // Directors / VPs: money given to the company, paid for it from their own account / card / pocket,
  // salary earned (Salary Sheet months) and money taken from it — and who owes whom.
  const LEDGER_KIND = { gave: ['Given to company', 'good'], paid: ['Paid for company', 'accent'], salary: ['Salary earned', 'accent'], took: ['Taken from company', 'warn'] };
  function ledgerCard(e, page) {
    const given = rows('MoneyIn').filter((x) => x.employeeId === e.id && x.type !== 'Advance returned')
      .map((x) => ({ date: x.date, kind: 'gave', amount: num(x.amount), text: x.type + (x.mode ? ' · ' + x.mode : '') + (x.notes ? ' · ' + x.notes : ''), ref: x.id }));
    // entries typed in the dashboard: paid from his own bank / card, money that came into it, and what the company paid him
    const first0 = String(e.name || '').trim().split(/\s+/)[0];
    const hisAcc = (a) => first0.length >= 3 && !isCompanyAcc(a) && new RegExp('\\b' + first0.replace(/[.*+?^${}()|[\]\\]/g, '') + '\\b', 'i').test(a);
    const typed = [];
    moneyMoves().filter((x) => x.t !== 'MoneyIn' || x.rec.employeeId !== e.id).forEach((x) => {
      if (hisAcc(x.account)) typed.push({ date: x.date, kind: x.dir < 0 ? 'paid' : 'took', amount: x.amount, text: x.text + ' · ' + x.account, ref: x.rec.id });
      else if (x.who === e.id && x.dir < 0) typed.push({ date: x.date, kind: 'took', amount: x.amount, text: x.text + ' · ' + x.account, ref: x.rec.id });
    });
    // spent from their own pocket, entered as their expense in the dashboard (sheet-tab lines come with the Day Book above)
    rows('EmployeeExpenses').filter((x) => x.employeeId === e.id && !/\[daybook\]/.test(x.notes || '')).forEach((x) => {
      typed.push({ date: x.date, kind: 'paid', amount: num(x.amount), text: [x.expenseType, x.fromTo].filter(Boolean).join(' · ') + ' (own pocket)', ref: x.id });
    });
    // salary earned for the months paid in the dashboard (months in the Salary Sheet come from the sheet)
    rows('SalaryPayments').filter((p) => p.employeeId === e.id && !((S.salarySheet || {})[p.salaryMonth] || {})[first0.toLowerCase()]).forEach((p) => {
      const sx = salaryFor(e, p.salaryMonth);
      const earned = round2(sx.base - sx.deduction + sx.bonus);
      if (earned > 0) typed.push({ date: cycleRange(p.salaryMonth).to, kind: 'salary', amount: earned, text: 'Salary for ' + fmtMonth(p.salaryMonth), ref: p.id });
    });
    const list = ((S.personLedger || {})[e.id] || []).concat(given, typed).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    if (!list.length) return '';
    const first = String(e.name || '').split(/\s+/)[0];
    const t = { gave: 0, paid: 0, salary: 0, took: 0 };
    let run = 0;
    const rowsL = list.map((x, i) => { t[x.kind] += num(x.amount); run = round2(run + (x.kind === 'took' ? -1 : 1) * num(x.amount)); return Object.assign({ id: 'L' + i, n: i, run: run }, x); });
    const bal = round2(t.gave + t.paid + t.salary - t.took);
    const st = ui(page);
    const shown = rowsL.filter((x) => !st.lk || x.kind === st.lk).filter((x) => matchQ(page, x.text, x.date));
    let h = '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>Account with the company</h2><span class="badge ' + (bal >= 0 ? 'good' : 'bad') + '">' +
      (Math.abs(bal) < 1 ? 'Settled' : bal > 0 ? 'Company owes ' + esc(first) + ' ' + inr(bal) : esc(first) + ' owes the company ' + inr(-bal)) + '</span></div><div class="card-body">' +
      '<div class="kpis" style="margin-bottom:12px">' +
      kpi('Given to company', inr(t.gave), 'money put in', 'good') +
      kpi('Paid for company', inr(t.paid), 'own account / card / pocket') +
      kpi('Salary earned', inr(t.salary), 'months in the Salary Sheet') +
      kpi('Taken from company', inr(t.took), 'imprest, salary, repayment', t.took ? 'bad' : '') +
      kpi('Balance', inr(Math.abs(bal)), Math.abs(bal) < 1 ? 'nothing due' : bal > 0 ? 'company owes ' + esc(first) : esc(first) + ' owes the company', bal >= 0 ? 'good' : 'bad') + '</div>' +
      '<div class="filters">' + searchFilter(page, 'Search in the account…') + selectFilter(page, 'lk', 'All entries', Object.keys(LEDGER_KIND).map((k) => [k, LEDGER_KIND[k][0]])) + csvBtn('ledger-' + e.id) + '</div>' +
      dataTable('ledger-' + e.id, [
        { k: 'date', l: 'Date', v: (x) => x.date + String(x.n).padStart(5, '0'), f: (x) => esc(fmtDate(x.date)), csv: (x) => x.date },
        { k: 'kind', l: 'Type', f: (x) => '<span class="badge ' + LEDGER_KIND[x.kind][1] + '">' + LEDGER_KIND[x.kind][0] + '</span>', csv: (x) => LEDGER_KIND[x.kind][0] },
        { k: 'text', l: 'Details', primary: true, f: (x) => esc(x.text) },
        { k: 'amount', l: 'Amount', r: true, v: (x) => (x.kind === 'took' ? -1 : 1) * num(x.amount), f: (x) => '<span class="' + (x.kind === 'took' ? 'neg' : 'pos') + '">' + (x.kind === 'took' ? '− ' : '+ ') + inr(x.amount) + '</span>' },
        { k: 'run', l: 'Balance', r: true, v: (x) => x.run, f: (x) => inr(x.run) },
      ], shown, { name: e.name + ' account', sort: { k: 'date', dir: 'desc' }, empty: 'No entries' }) +
      '<p class="small muted" style="margin-bottom:0">From the Day Book (lines that name ' + esc(first) + ': received from them, paid from their account / card, or paid to them), their own expense tab, and their salary from the Salary Sheet. Balance + = the company owes ' + esc(first) + '.</p></div></div>';
    return h;
  }

  // Expenses entered twice for one employee. Returns [extra copy, the one kept, why, fromTab]:
  //  - made in the dashboard and also read from the employee's sheet tab (dates often differ a little) → the
  //    sheet-tab copy goes; the dashboard entry is always kept (the dashboard is where work is done)
  //  - typed twice: same amount, km and words, within 10 days or the same day one month off (15 Nov / 15 Dec) → the later one
  function expenseDups(empId) {
    const all = rows('EmployeeExpenses').filter((x) => (!empId || x.employeeId === empId) && x.date);
    const isTab = (x) => /\[daybook\]/.test(x.notes || '');
    const days = (p, q) => Math.abs(new Date(p + 'T00:00:00') - new Date(q + 'T00:00:00')) / 864e5;
    const words = (x) => String([x.fromTo, String(x.notes || '').replace(/\[daybook\].*/, '')].join(' ')).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const same = (a, b) => a.employeeId === b.employeeId && Math.abs(num(a.amount) - num(b.amount)) < 0.5 && String(num(a.km) || '') === String(num(b.km) || '');
    const out = [], used = new Set();
    all.filter((t) => !isTab(t)).forEach((t) => {
      const twin = all.find((x) => isTab(x) && !used.has(x.id) && same(x, t) && days(x.date, t.date) <= 10);
      if (twin) { used.add(twin.id); used.add(t.id); out.push([twin, t, 'sheet-tab copy of your dashboard entry of ' + fmtDate(t.date), true]); }
    });
    const typed = all.filter((t) => !isTab(t) && !used.has(t.id)).sort((a, b) => (a.date < b.date ? -1 : 1));
    typed.forEach((t, i) => {
      if (used.has(t.id)) return;
      typed.slice(i + 1).forEach((u) => {
        if (used.has(u.id) || used.has(t.id) || !same(t, u)) return;
        const wt = words(t), wu = words(u);
        const sameWords = wt && wt === wu;
        const monthOff = t.date.slice(8) === u.date.slice(8) && days(t.date, u.date) <= 62;
        if ((sameWords && (days(t.date, u.date) <= 10 || monthOff)) || (t.date === u.date && (sameWords || !wt || !wu))) {
          used.add(u.id); out.push([u, t, (monthOff && t.date !== u.date ? 'same as ' + fmtDate(t.date) + ' — month typed wrong?' : 'same as ' + fmtDate(t.date))]);
        }
      });
    });
    return out;
  }
  function dupNotice(dups, withName) {
    return '<div class="notice" style="margin:0 0 12px"><b>⚠ Entered twice: ' + inr(sum(dups.map((d) => d[0]), 'amount')) + '</b> — your dashboard entries are kept; remove the extra copy so nothing is counted twice:<ul style="margin:6px 0 0;padding-left:18px">' +
      dups.map((d) => '<li style="margin-bottom:4px">' + (withName ? '<b>' + esc(empName(d[0].employeeId)) + '</b> · ' : '') + esc(fmtDate(d[0].date)) + ' · ' + inr(d[0].amount) + (num(d[0].km) ? ' · ' + d[0].km + ' km' : '') + ' · ' + esc([d[0].expenseType, d[0].fromTo].filter(Boolean).join(' — ').slice(0, 60)) +
        ' <span class="small muted">(' + esc(d[2]) + ')</span>' + (!canWrite() ? '' : d[3]
          ? ' <button class="btn sm" data-act="ignore-tab" data-id="' + esc(d[0].id) + '" title="The sheet is not changed; the dashboard stops reading this line">' + icon('trash') + 'Remove sheet copy (keep yours)</button>'
          : ' <button class="btn sm danger" data-act="del" data-t="EmployeeExpenses" data-id="' + esc(d[0].id) + '">' + icon('trash') + 'Delete this copy</button>') + '</li>').join('') + '</ul></div>';
  }

  // Conveyance / expense payments to employees.
  function expPaysTable(id, list, title, withName) {
    return '<h2 style="margin:16px 0 10px">' + esc(title) + '</h2><div class="card" style="margin-bottom:16px">' + dataTable(id, [
      { k: 'date', l: 'Paid on', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
      ...(withName ? [{ k: 'employee', l: 'Employee', primary: true, v: (r) => empName(r.employeeId), f: (r) => '<a href="#/employees/' + encodeURIComponent(r.employeeId) + '"><b>' + esc(empName(r.employeeId)) + '</b></a>' }] : []),
      { k: 'mode', l: 'Mode', primary: !withName, f: (r) => esc(r.mode || '') + (r.notes ? '<div class="cell-sub">' + esc(String(r.notes).replace(/\s*\[daybook\]\s*/, ' ')) + '</div>' : '') },
      { k: 'month', l: 'Pays expenses of', v: (r) => r.salaryMonth, f: (r) => esc(fmtMonth(r.salaryMonth)) },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], list, { actions: (r) => rowActions('ExpensePayments', r), name: title, sort: { k: 'date', dir: 'desc' }, empty: 'No conveyance / expense paid for this month' }) + '</div>';
  }

  // The salary slip lines: salary part, expenses part (running), payments and what moves to next month.
  function slipRows(s, month, mine) {
    const r = (label, v, cls) => '<span>' + label + '</span><span class="num' + (cls ? ' ' + cls : '') + '">' + v + '</span>';
    let h = r('Base salary' + (s.afterLeft ? ' <span class="small muted">(left — last working day ' + esc(fmtDate(s.lastDay)) + ')</span>' : s.offSheet ? ' <span class="small muted">(' + (s.offBefore ? 'not on the Salary Sheet yet — first sheet ' + esc(fmtMonth(s.offBefore)) + ' does not list them' : 'not on the ' + esc(fmtMonth(month)) + ' Salary Sheet') + ')</span>' : ''), inr(s.base));
    if (s.returned) {
      if (s.adv.length) h += r('− Advances (' + s.adv.length + ')', inr(round2(s.advances + s.returned)), 'neg');
      h += r('+ Advance returned (' + s.ret.length + ')', inr(s.returned), 'pos');
    } else if (s.advances) h += r('− Advances (' + s.adv.length + ')', inr(s.advances), 'neg');
    if (s.overIn) h += r('− Taken more than ' + esc(fmtMonth(s.overFrom)) + ' salary', inr(s.overIn), 'neg');
    if (s.deduction) h += r('− ' + (s.leaveCut ? [s.absentDays ? 'Leave / absent (' + s.absentDays + ' day' + (s.absentDays === 1 ? '' : 's') + ')' : '', s.joinDays ? 'Joined ' + fmtDate(s.emp.joiningDate) + ' (' + s.joinDays + ' day' + (s.joinDays === 1 ? '' : 's') + ' before joining)' : '', s.leftDays ? 'Left ' + fmtDate(s.lastDay) + ' (' + s.leftDays + ' day' + (s.leftDays === 1 ? '' : 's') + ' after the last working day)' : '', !s.absentDays && !s.joinDays && !s.leftDays ? 'Part month (as per Salary Sheet)' : ''].filter(Boolean).join(' + ') : 'Other deduction'), inr(s.deduction), 'neg');
    if (s.bonus) h += r('+ Bonus / incentive', inr(s.bonus), 'pos');
    h += r('<b>Salary for ' + esc(fmtMonth(month)) + '</b>', '<b>' + inr(s.salaryPart) + '</b>');
    h += r('+ Expenses this month (' + s.exp.length + ')', inr(s.expenses), 'pos');
    if (s.carryIn > 0.5) h += r('+ Expenses still due till ' + esc(fmtMonth(s.carryFrom)), inr(s.carryIn), 'pos');
    if (s.carryIn < -0.5) h += r('− Paid ahead on expenses till ' + esc(fmtMonth(s.carryFrom)), inr(-s.carryIn), 'neg');
    if (s.expPaid) h += r('− Paid expense / conveyance (' + s.expPays.length + ')', inr(s.expPaid), 'neg');
    h += r('<b>Expenses due</b>', '<b>' + inr(s.expDue) + '</b>');
    h += '<span class="total">Net payable</span><span class="total num">' + inr(s.net) + '</span>';
    h += r('Salary paid' + (s.pay ? ' on ' + esc(fmtDate(s.pay.paidDate)) + (mine && s.pay.mode ? ' · ' + esc(s.pay.mode) : '') : ''), inr(s.paid));
    if (s.paidToExp) h += r('<span class="small muted">of which paid towards expenses</span>', inr(s.paidToExp));
    if (s.setOff) h += r('<span class="small muted">expenses set off against money taken</span>', inr(s.setOff));
    if (s.carryOut > 0.5) h += r('→ Expenses still due, moved to ' + esc(fmtMonth(s.carryTo)), inr(s.carryOut));
    if (s.carryOut < -0.5) h += r('→ Paid ahead on expenses, kept for ' + esc(fmtMonth(s.carryTo)), inr(-s.carryOut));
    if (s.oldExpPaid) h += r('<span class="small muted">paid for expenses from before the dashboard</span>', inr(s.oldExpPaid));
    if (s.overOut) h += r('→ Taken more than this salary — cut from ' + esc(fmtMonth(s.overTo)) + ' salary', inr(s.overOut));
    if (s.cleared) h += r('<span class="pos">✓ Account clear till ' + esc(fmtMonth(s.cleared)) + '</span>', '—');
    if (Math.abs(s.balance) > 0.009 && (s.pay || s.expPaid)) h += s.balance < 0 ? r('Extra paid', inr(-s.balance)) : r('Balance', inr(s.balance), 'neg');
    return h;
  }

  // Paid = nothing left to pay (by payments, or the advances already cover the salary).
  function slipStatus(s) {
    if (s.cleared) return 'Paid';
    if (s.offSheet && !s.pay && Math.abs(s.balance) < 0.01 && !s.advances) return 'Not due';
    if (s.balance <= 0.009 && (s.pay || s.advances > 0 || s.overOut || s.overIn || s.expPaid)) return 'Paid';
    return !s.pay ? 'Pending' : 'Partial';
  }
  function salaryFor(emp, month) {
    const mine = (t) => rows(t).filter((x) => x.employeeId === emp.id);
    return salaryWithCarry(emp, month, { exp: mine('EmployeeExpenses'), adv: mine('SalaryAdvances'), pays: mine('SalaryPayments'), exppays: mine('ExpensePayments'), ret: mine('MoneyIn').filter((x) => x.type === 'Advance returned'), sheet: S.salarySheet, leaves: (S.leaveDays || []).filter((l) => l.employeeId === emp.id) });
  }

  // left the company: last working day passed, or marked Inactive
  const hasLeft = (e) => e.status === 'Inactive' || (!!e.leavingDate && e.leavingDate < today());
  function salaryEmployees(month) {
    return rows('Employees').filter((e) => {
      const hasRecords = ['EmployeeExpenses', 'SalaryAdvances', 'SalaryPayments'].some((t) => rows(t).some((x) => x.employeeId === e.id && x.salaryMonth === month));
      if (hasRecords) return true;
      if (e.status !== 'Active' || !salaryAt(e, month)) return false;
      if (e.leavingDate && cycleRange(month).from > e.leavingDate) return false;
      return !e.joiningDate || e.joiningDate <= cycleRange(month).to;
    });
  }

  // Employee expenses that were bought for the office.
  // Something an employee bought for the office with their own money (tea, milk, stationery…): an office cost,
  // counted once — repaying the employee later is not a second cost. The category is guessed when left blank.
  function officeCatOf(x) {
    if (x.officeCategory) return x.officeCategory;
    if (num(x.km) || /auto|cab|bike|travel|fuel|petrol|bus|train|site/i.test(x.expenseType || '')) return '';
    const t = [x.expenseType, x.fromTo, x.notes].join(' ').toLowerCase();
    const cats = ((S.settings || {}).lists || {}).officeCategories || [];
    const pick = (re, name) => (re.test(t) ? cats.find((c) => c.toLowerCase() === name.toLowerCase()) || name : '');
    return pick(/\btea\b|coffe|milk|sugar|biscu|chai|\bcups?\b/, 'Tea / Coffee / Milk / Sugar') || pick(/water/, 'Water Bottle') ||
      pick(/stationer|\bpens?\b|paper|printing/, 'Stationery') || pick(/clean|phenyl|broom|harpic/, 'Cleaning') || '';
  }
  const officePurchases = () => rows('EmployeeExpenses').filter((x) => officeCatOf(x));
  function officePurchaseStatus(x) {
    const pay = rows('SalaryPayments').find((p) => p.employeeId === x.employeeId && p.salaryMonth === x.salaryMonth);
    return pay && num(pay.paidAmount) > 0 ? 'Repaid with ' + fmtMonth(x.salaryMonth) + ' salary' : 'To repay with ' + fmtMonth(x.salaryMonth) + ' salary';
  }

  function cashFlow(p) {
    const f = (t, k) => rows(t).filter((r) => inRange(r[k || 'date'], p));
    const received = sum(f('ClientPayments'), 'amount');
    const mi = f('MoneyIn');
    const otherIn = sum(mi, 'amount');
    const capital = sum(mi.filter((x) => !MONEYIN_INCOME.includes(x.type) && x.type !== 'Advance returned'), 'amount');
    const work = f('ClientWork');
    const labour = sum(work.filter((w) => w.costType === 'Labour'), 'amount');
    const material = sum(work.filter((w) => w.costType === 'Material'), 'amount');
    const workOther = sum(work, 'amount') - labour - material;
    const advances = sum(f('SalaryAdvances'), 'amount');
    // Office things an employee bought and got back with salary: counted as office, not salary (same total).
    let officeViaSalary = 0;
    f('SalaryPayments', 'paidDate').forEach((p) => {
      const o = sum(officePurchases().filter((x) => x.employeeId === p.employeeId && x.salaryMonth === p.salaryMonth), 'amount');
      officeViaSalary += Math.min(o, num(p.paidAmount));
    });
    const office = sum(f('OfficeExpenses'), 'amount') + officeViaSalary;
    const salary = sum(f('SalaryPayments', 'paidDate'), 'paidAmount') - officeViaSalary;
    const out = labour + material + workOther + office + advances + salary;
    // taken by / repaid to directors, loans repaid (not costs; transfers between own accounts are not counted)
    const otherOut = sum(f('MoneyOut').filter((x) => !outTransfer(x.type)), 'amount');
    return { received, otherIn, capital, labour, material, workOther, office, advances, salary, out, otherOut, net: received + otherIn - out - otherOut };
  }

  // ---------------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------------
  const SAFE_RETRY = ['bootstrap', 'save', 'remove', 'removeMany', 'dayBookSync', 'dayBookPreview', 'attendanceList', 'estimatesList', 'estimateGet', 'sheetTabs', 'audit', 'docList', 'leaveList', 'guidesList'];
  const newRecordId = (table) => {
    const pre = { Clients: 'CL', ClientWork: 'CW', ClientPayments: 'CP', OfficeExpenses: 'OE', Employees: 'EM', EmployeeExpenses: 'EX', SalaryAdvances: 'AD', SalaryPayments: 'SP', ExpensePayments: 'EP', MoneyIn: 'MI', MoneyOut: 'MO' }[table];
    if (!pre) return '';
    const d = new Date(); const p2 = (n) => String(n).padStart(2, '0');
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'; const rnd = new Uint8Array(6); crypto.getRandomValues(rnd);
    return pre + '-' + String(d.getFullYear()).slice(2) + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + Array.from(rnd, (b) => abc[b % 36]).join('');
  };
  async function api(action, payload) {
    const body = Object.assign({}, payload || {}, { action: action, token: S.token });
    if (!/^(bootstrap|sheetTabs|login|ping|me|attendanceToday)$/.test(action)) S.sheetStale = true;
    let res;
    if (DEMO) {
      res = Demo.call(body);
    } else {
      if (!CFG.API_URL) throw new Error('API URL is not set in assets/js/config.js');
      let r;
      // Google sometimes drops a request. Reads and saves are safe to send again
      // (a new record carries its own id), so try up to 3 times.
      const tries = SAFE_RETRY.includes(action) ? 3 : 1;
      for (let n = 1; ; n++) {
        try {
          r = await fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
          break;
        } catch (e) {
          if (n < tries) { await new Promise((ok) => setTimeout(ok, 1500 * n)); continue; }
          throw new Error(navigator.onLine === false ? 'You are offline — check the internet and try again.'
            : 'The server did not answer (Google Apps Script). Please try again in a moment' + (action === 'save' ? ' — if the entry then appears twice, delete one.' : '.') +
              ' If it keeps failing: Apps Script → Executions shows the reason.');
        }
      }
      if (!r.ok) throw new Error('Server error (' + r.status + ')');
      res = await r.json();
    }
    if (!res.ok) {
      const e = new Error(res.error || 'Request failed');
      e.code = res.code;
      if (res.code === 'AUTH' && action !== 'login') {
        clearSession();
        render();
      }
      throw e;
    }
    return res;
  }

  function clearSession() {
    S.token = null;
    S.user = null;
    S.data = {};
    S.sheet = null;
    S.autoSynced = false;
    S.est = null;
    S.estimates = [];
    S.attRows = {};
    S.attendanceToday = null;
    store.del('am_token');
  }

  async function loadAll() {
    const r = await api('bootstrap');
    S.user = r.user;
    S.settings = r.settings;
    S.data = r.data;
    S.users = r.users;
    S.estimates = r.estimates || [];
    S.attendanceToday = r.attendanceToday || null;
    S.me = r.me || { employee: null };
    S.guides = r.guides || [];
    S.defaultRules = r.defaultRules || [];
    S.leaves = r.leaves || [];
    S.apiVersion = r.apiVersion || '';
    S.salarySheet = r.salarySheet || {};
    S.tabAdvances = r.tabAdvances || {};
    S.tabSkipped = r.tabSkipped || {};
    S.personLedger = r.personLedger || {};
    S.doubts = r.doubts || {};
    S.autoDoubts = r.autoDoubts || {};
    S.salaryLines = r.salaryLines || [];
    if (!ACCOUNTS_ROLES.includes(r.user.role)) S.data = Object.assign({}, S.data || {}, { Clients: r.clientsLite || [] }); // names only, no amounts
    S.approver = !!r.approver;
    S.pendingApprovals = r.pendingApprovals || [];
    S.autoSync = !!r.autoSync;
    S.leaveDays = r.leaveDays || [];
  }

  async function saveRecord(table, record) {
    const r = await api('save', { table: table, record: record, newId: record.id ? '' : newRecordId(table) });
    const arr = S.data[table] || (S.data[table] = []);
    const i = arr.findIndex((x) => x.id === r.record.id);
    if (i >= 0) arr[i] = r.record; else arr.push(r.record);
    return r.record;
  }

  async function removeRecord(table, id) {
    await api('remove', { table: table, id: id });
    S.data[table] = rows(table).filter((x) => x.id !== id);
  }

  // ---------------------------------------------------------------------------
  // Generic table
  // ---------------------------------------------------------------------------
  const PAGE_SIZE = 20;
  function dataTable(id, cols, data, opts) {
    opts = opts || {};
    const sort = (S.ui.sort || {})[id] || opts.sort;
    let list = data.slice();
    if (sort) {
      const col = cols.find((c) => c.k === sort.k);
      if (col) {
        const val = col.v || ((r) => r[col.k]);
        list.sort((a, b) => {
          const x = val(a);
          const y = val(b);
          const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true });
          return sort.dir === 'desc' ? -cmp : cmp;
        });
      }
    }
    // rows that always go to the bottom, whatever the sort (e.g. employees who have left)
    if (opts.last) list = list.filter((r) => !opts.last(r)).concat(list.filter((r) => opts.last(r)));
    S.tables[id] = { cols: cols, rows: list, name: opts.name || id };

    if (!list.length) return '<div class="empty">' + esc(opts.empty || 'No records yet') + '</div>';
    // 20 rows per page; totals and CSV export still use every row.
    const size = opts.pageSize || PAGE_SIZE;
    const pages = Math.max(1, Math.ceil(list.length / size));
    S.ui.pg = S.ui.pg || {};
    const pg = Math.min(Math.max(1, S.ui.pg[id] || 1), pages);
    const shown = list.slice((pg - 1) * size, pg * size);

    const actions = opts.actions && canWrite();
    let h = '<div class="table-wrap"><table class="data cards"><thead><tr>';
    cols.forEach((c) => {
      const arrow = sort && sort.k === c.k ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : '';
      h += '<th class="' + (c.r ? 'r' : '') + '" data-act="sort" data-id="' + id + '" data-k="' + c.k + '">' + esc(c.l) + arrow + '</th>';
    });
    if (actions) h += '<th class="actions"></th>';
    h += '</tr></thead><tbody>';
    shown.forEach((r) => {
      const rc = [opts.onRow ? 'clickable' : '', opts.rowClass ? opts.rowClass(r) : ''].join(' ').trim();
      const click = (rc ? ' class="' + rc + '"' : '') + (opts.onRow ? ' data-act="' + opts.onRow + '" data-id="' + esc(r.id) + '"' : '');
      h += '<tr' + click + '>';
      cols.forEach((c) => {
        const cls = [c.r ? 'r num' : '', c.primary ? 'primary-cell' : ''].join(' ').trim();
        const content = c.f ? c.f(r) : esc(r[c.k]);
        h += '<td class="' + cls + '" data-label="' + esc(c.l) + '"><div>' + (content === '' ? '<span class="muted">—</span>' : content) + '</div></td>';
      });
      if (actions) {
        h += '<td class="actions">' + opts.actions(r) + '</td>';
      }
      h += '</tr>';
    });
    h += '</tbody>';
    if (cols.some((c) => c.total)) {
      h += '<tfoot><tr>';
      cols.forEach((c, i) => {
        let v = '';
        if (c.total) v = c.plain ? String(sum(list, c.v || c.k)) : inr(sum(list, c.v || c.k));
        else if (i === 0) v = 'Total (' + list.length + ')';
        h += '<td class="' + (c.r ? 'r num' : '') + '" data-label="' + esc(c.l) + '">' + v + '</td>';
      });
      if (actions) h += '<td class="actions"></td>';
      h += '</tr></tfoot>';
    }
    h += '</table></div>';
    if (pages > 1) {
      const btn = (p, label, dis) => '<button class="btn sm' + (p === pg ? ' primary' : '') + '" data-act="page" data-id="' + id + '" data-p="' + p + '"' + (dis ? ' disabled' : '') + '>' + label + '</button>';
      const nums = [];
      for (let p = 1; p <= pages; p++) if (p === 1 || p === pages || Math.abs(p - pg) <= 1) nums.push(p); else if (nums[nums.length - 1] !== '…') nums.push('…');
      h += '<div class="pager"><span class="small muted">' + ((pg - 1) * size + 1) + '–' + Math.min(pg * size, list.length) + ' of ' + list.length + '</span><div class="sp">' +
        btn(pg - 1, '‹ Prev', pg === 1) + nums.map((p) => (p === '…' ? '<span class="muted">…</span>' : btn(p, String(p)))).join('') + btn(pg + 1, 'Next ›', pg === pages) + '</div></div>';
    }
    return h;
  }

  const billLink = (r) => (r && r.billFile ? ' <a href="#" class="bill-link" title="View bill" data-act="doc-view" data-id="' + esc(r.billFile) + '">📎</a>' : '');
  // ❓ To check: an entry someone (or the dashboard) is not sure about. Day Book entries are keyed by their Day Book line.
  const doubtKey = (r) => (String(r.notes || '').match(/Day Book (DB-[\w-]+)/) || [])[1] || r.id;
  function doubtOf(r) {
    const k = doubtKey(r);
    const m = (S.doubts || {})[k];
    if (m && m.note === '✓') return null; // checked — also hides what the dashboard found
    if (m) return { key: k, note: m.note, manual: true };
    const a = (S.autoDoubts || {})[k];
    return a ? { key: k, note: a, manual: false } : null;
  }
  function rowActions(table, r) {
    const d = doubtOf(r);
    return (canWrite() ? '<button class="btn ghost sm icon" title="' + esc(d ? '❓ ' + d.note + (d.manual ? ' — click to clear' : ' (found by the dashboard) — click to keep / clear') : 'Mark ❓ to check') + '" data-act="doubt" data-key="' + esc(doubtKey(r)) + '" style="' + (d ? 'color:var(--warn);font-weight:700' : 'opacity:.45') + '">❓</button>' : '') +
      '<button class="btn ghost sm icon" title="Edit" data-act="edit" data-t="' + table + '" data-id="' + esc(r.id) + '">' + icon('edit') + '</button>' +
      '<button class="btn ghost sm icon danger" title="Delete" data-act="del" data-t="' + table + '" data-id="' + esc(r.id) + '">' + icon('trash') + '</button>';
  }

  function exportCsv(id) {
    const t = S.tables[id];
    if (!t) return;
    const strip = (h) => { const d = document.createElement('div'); d.innerHTML = h; return d.textContent.replace(/\s+/g, ' ').trim(); };
    const cell = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const lines = [t.cols.map((c) => cell(c.l)).join(',')];
    t.rows.forEach((r) => {
      lines.push(t.cols.map((c) => {
        if (c.csv) return cell(c.csv(r));
        if (c.v) return cell(c.v(r));
        return cell(c.f ? strip(c.f(r)) : r[c.k]);
      }).join(','));
    });
    const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = t.name.replace(/[^\w-]+/g, '_') + '_' + today() + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const csvBtn = (id) => '<button class="btn sm" data-act="csv" data-id="' + id + '">' + icon('download') + 'Export</button>';
  const addBtn = (table, label, presets) => canWrite()
    ? '<button class="btn primary" data-act="add" data-t="' + table + '"' + (presets ? " data-presets='" + esc(JSON.stringify(presets)) + "'" : '') + '>' + icon('plus') + esc(label) + '</button>'
    : '';

  const kpi = (label, value, foot, cls) => '<div class="kpi ' + (cls || '') + '"><div class="label">' + esc(label) + '</div><div class="value num">' + value + '</div>' + (foot ? '<div class="foot">' + foot + '</div>' : '') + '</div>';

  // Access level shown together with the designation (e.g. "Design Manager · Staff").
  function accessBadge(u) {
    return '<span class="badge ' + ({ Admin: 'accent', Accountant: 'good' }[u.role] || '') + '" title="Access: ' + esc(u.role) + '">' +
      (u.designation ? esc(u.designation) + ' · ' : '') + esc(u.role) + '</span>';
  }

  function statusBadge(s) {
    const map = { Ongoing: 'accent', Completed: 'good', 'On Hold': 'warn', Cancelled: 'bad', Active: 'good', Inactive: '', Paid: 'good', 'Not due': '', Unpaid: 'warn', Pending: 'warn', Partial: 'warn', Present: 'good', Late: 'warn', 'Half Day': 'warn', Leave: '', Absent: 'bad', Holiday: '', Draft: '', Sent: 'accent', Approved: 'good', Rejected: 'bad', Admin: 'accent', Accountant: 'good', Staff: '' };
    return s ? '<span class="badge ' + (map[s] || '') + '">' + esc(s) + '</span>' : '';
  }

  // ---------------------------------------------------------------------------
  // Form modal
  // ---------------------------------------------------------------------------
  function openModal(title, bodyHtml, opts) {
    opts = opts || {};
    const root = $('#modal-root');
    root.innerHTML = '<div class="modal-back" data-act="modal-bg"><div class="modal' + (opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<form novalidate><div class="modal-head"><h2>' + esc(title) + '</h2><button type="button" class="btn ghost icon" data-act="modal-close" aria-label="Close">✕</button></div>' +
      '<div class="modal-body">' + bodyHtml + '<div class="form-error hidden" style="margin-top:14px"></div></div>' +
      '<div class="modal-foot">' + (opts.foot || '<button type="button" class="btn" data-act="modal-close">Cancel</button><button type="submit" class="btn primary">' + esc(opts.submit || 'Save') + '</button>') + '</div>' +
      '</form></div></div>';
    document.body.style.overflow = 'hidden';
    const form = $('form', root);
    if (opts.onSubmit) {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const err = $('.form-error', form);
        err.classList.add('hidden');
        const btn = $('button[type=submit]', form);
        btn.disabled = true;
        const label = btn.textContent;
        btn.textContent = 'Saving…';
        try {
          await opts.onSubmit(form);
          closeModal();
        } catch (e) {
          err.textContent = e.message;
          err.classList.remove('hidden');
        } finally {
          btn.disabled = false;
          btn.textContent = label;
        }
      });
    }
    const first = $('input:not([readonly]):not([type=hidden]), select:not([disabled]), textarea', form);
    if (first && window.innerWidth > 640) first.focus();
    return form;
  }

  function closeModal() {
    $('#modal-root').innerHTML = '';
    document.body.style.overflow = '';
  }

  function refOptions(ref, current) {
    let items;
    if (ref === 'Clients') {
      items = rows('Clients').filter((c) => c.status !== 'Cancelled' || c.id === current)
        .sort((a, b) => a.name.localeCompare(b.name)).map((c) => [c.id, c.name + (c.clientCode ? ' · ' + c.clientCode : '')]);
    } else {
      items = rows('Employees').filter((e) => e.status === 'Active' || e.id === current)
        .sort((a, b) => a.name.localeCompare(b.name)).map((e) => [e.id, e.name + (e.designation ? ' · ' + e.designation : '')]);
    }
    return items;
  }

  function fieldHtml(fd, val) {
    const id = 'f_' + fd.k;
    const req = fd.req ? ' <span class="req">*</span>' : '';
    let input;
    const v = val === undefined || val === null ? '' : val;
    if (fd.t === 'select' || fd.t === 'ref') {
      let opts = fd.t === 'ref' ? refOptions(fd.ref, v) : ((typeof fd.opts === 'function' ? fd.opts() : fd.opts) || list(fd.list)).map((o) => [o, o]);
      if (v !== '' && !opts.some((o) => o[0] === v)) opts = opts.concat([[v, fd.t === 'ref' ? (clientName(v) || empName(v) || v) : v]]);
      const addNew = fd.list && canWrite();
      input = '<select class="input" id="' + id + '" name="' + fd.k + '"' + (addNew ? ' data-list="' + fd.list + '" data-label="' + esc(fd.l) + '"' : '') + '><option value="">' + (fd.req ? 'Select…' : '—') + '</option>' +
        opts.map((o) => '<option value="' + esc(o[0]) + '"' + (o[0] === v ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') +
        (addNew ? '<option value="__new__">+ Add new…</option>' : '') + '</select>';
    } else if (fd.t === 'file') {
      // PDF or photo (phones offer the camera). Uploaded after the entry is saved.
      input = '<input type="hidden" name="' + fd.k + '" value="' + esc(v) + '"><input class="input" id="' + id + '" name="' + fd.k + '__file" type="file" accept="image/*,application/pdf">' +
        (v ? '<span class="field-hint">📎 <a href="#" data-act="doc-view" data-id="' + esc(v) + '">View the current bill</a> — choose a new file to replace it</span>' : '<span class="field-hint">PDF or photo, up to 10 MB</span>');
    } else if (fd.t === 'textarea') {
      input = '<textarea class="input" id="' + id + '" name="' + fd.k + '" rows="2">' + esc(v) + '</textarea>';
    } else {
      const type = { money: 'number', number: 'number', date: 'date', month: 'month', tel: 'tel', email: 'email' }[fd.t] || 'text';
      const extra = fd.t === 'money' || fd.t === 'number' ? ' step="any" inputmode="decimal"' : '';
      input = '<input class="input" id="' + id + '" name="' + fd.k + '" type="' + type + '" value="' + esc(v) + '"' + extra + '>';
    }
    return '<label class="field' + (fd.full ? ' full' : '') + '" data-field="' + fd.k + '" for="' + id + '"><span>' + esc(fd.l) + req + '</span>' + input +
      (fd.hint ? '<span class="field-hint">' + esc(fd.hint) + '</span>' : '') + '</label>';
  }

  function openForm(table, rec, presets, after) {
    const def = TABLES[table];
    const isNew = !rec;
    const r = {};
    def.fields.forEach((fd) => { if (isNew && fd.def) r[fd.k] = fd.def(); });
    Object.assign(r, presets || {}, rec || {});

    const body = '<div class="form-grid">' + def.fields.map((fd) => fieldHtml(fd, r[fd.k])).join('') + '</div>';
    const touched = new Set();
    let form;
    const api_ = {
      get: (k) => { const el = form.elements[k]; return el ? el.value : ''; },
      set: (k, v) => { const el = form.elements[k]; if (el && el.value !== String(v)) el.value = v; },
      touched: (k) => touched.has(k),
      isNew: isNew,
    };
    const refresh = (key) => {
      if (def.onChange) def.onChange(api_, key);
      def.fields.forEach((fd) => {
        const wrap = $('[data-field="' + fd.k + '"]', form);
        if (fd.show) wrap.classList.toggle('hidden', !fd.show(api_));
        const el = form.elements[fd.k];
        const ro = fd.readonly ? fd.readonly(api_) : false;
        if (el.tagName === 'SELECT') el.disabled = ro; else el.readOnly = ro;
      });
    };

    form = openModal((isNew ? 'Add ' : 'Edit ') + def.title.toLowerCase(), body, {
      submit: isNew ? 'Add' : 'Save changes',
      onSubmit: async () => {
        const out = isNew ? {} : { id: rec.id };
        def.fields.forEach((fd) => {
          let v = api_.get(fd.k).trim();
          if (fd.t === 'money' || fd.t === 'number') v = v === '' ? '' : Number(v);
          if (fd.show && !fd.show(api_)) v = '';
          out[fd.k] = v;
        });
        def.fields.forEach((fd) => {
          if (fd.req && (out[fd.k] === '' || out[fd.k] === undefined)) throw new Error(fd.l + ' is required');
          if ((fd.t === 'money' || fd.t === 'number') && out[fd.k] !== '' && !isFinite(out[fd.k])) throw new Error(fd.l + ' must be a number');
        });
        if ('amount' in out && out.amount !== '' && out.amount <= 0) throw new Error('Amount must be more than 0');
        const billField = def.fields.find((fd) => fd.t === 'file');
        const billInput = billField && form.elements[billField.k + '__file'];
        const billFileObj = billInput && billInput.files && billInput.files[0];
        if (billFileObj && billFileObj.size > 10 * 1024 * 1024) throw new Error('The bill file is larger than 10 MB');
        if (def.beforeSave) def.beforeSave(out);
        // The dashboard is where work happens: stop a second copy of the same entry before it is saved.
        const changed = isNew || num(out.amount) !== num(rec.amount) || out.date !== rec.date;
        // a date in the future is usually a typo (15 Dec for 15 Nov)
        if (changed && out.date && out.date > today() && form.dataset.futureOk !== out.date) {
          form.dataset.futureOk = out.date;
          throw new Error('The date ' + fmtDate(out.date) + ' is in the future — is it right? Press ' + (isNew ? 'Add' : 'Save') + ' again to keep it.');
        }
        // the same office purchase entered as an office expense AND as an employee's expense
        if (changed && (table === 'OfficeExpenses' || (table === 'EmployeeExpenses' && officeCatOf(out))) && form.dataset.officeOk !== out.date + out.amount) {
          const t0 = new Date(out.date + 'T00:00:00').getTime();
          const near = (x) => x.id !== out.id && Math.abs(num(x.amount) - num(out.amount)) < 0.5 && x.date && Math.abs(new Date(x.date + 'T00:00:00').getTime() - t0) <= 10 * 864e5;
          const other = table === 'OfficeExpenses' ? officePurchases().filter(near) : rows('OfficeExpenses').filter(near);
          if (other.length) {
            form.dataset.officeOk = out.date + out.amount;
            const o = other[0];
            throw new Error(table === 'OfficeExpenses'
              ? 'Already entered as bought by ' + empName(o.employeeId) + ' (' + fmtDate(o.date) + ', ' + inr(o.amount) + ') — it counts in office costs from there; paying the employee back is not a second cost. Press Add again only if this is a different purchase.'
              : 'Already entered as an office expense (' + fmtDate(o.date) + ', ' + inr(o.amount) + ' · ' + (o.description || o.category) + ') — counted twice in office costs if both stay. Press ' + (isNew ? 'Add' : 'Save') + ' again only if it is a different purchase.');
          }
        }
        const twins = changed ? findTwins(table, out) : [];
        const sig = JSON.stringify([table, out.amount, out.date, out.employeeId || out.clientId || out.category, out.km]);
        if (twins.length && form.dataset.dupOk !== sig) {
          form.dataset.dupOk = sig;
          throw new Error('This looks already entered: ' + twins.slice(0, 3).map((x) => fmtDate(x.date) + ' · ' + inr(x.amount) + (num(x.km) ? ' · ' + x.km + ' km' : '') + (x.notes && /\[daybook\]/.test(x.notes) ? ' (from the sheet)' : '') + (x.fromTo || x.description ? ' · ' + String(x.fromTo || x.description).slice(0, 40) : '')).join(' | ') + ' — if this is a different one, press ' + (isNew ? 'Add' : 'Save') + ' again.');
        }
        const saved = await saveRecord(table, out);
        if (out.account) store.set('am_account', out.account);
        if (billFileObj) {
          try {
            const up = await api('docUpload', { recordTable: table, recordId: saved.id, kind: 'Bill / Invoice', name: billFileObj.name, mime: billFileObj.type || 'application/octet-stream', data: await readAsBase64(billFileObj) });
            saved.billFile = up.doc.id;
          } catch (e) { toast('Saved, but the bill could not be uploaded: ' + e.message, true); }
        }
        toast(def.title + (isNew ? ' added' : ' updated'));
        if (after) after(saved);
        renderPage();
      },
    });
    form.addEventListener('input', (e) => { if (e.target.name) { touched.add(e.target.name); refresh(e.target.name); } });
    form.addEventListener('change', (e) => { if (e.target.name) { touched.add(e.target.name); refresh(e.target.name); } });
    refresh('__init');
  }

  // Records of the same person / client / category with the same amount (and km) within 10 days.
  const TWIN_KEY = { EmployeeExpenses: 'employeeId', SalaryAdvances: 'employeeId', ClientPayments: 'clientId', ClientWork: 'clientId', OfficeExpenses: 'category', ExpensePayments: 'employeeId' };
  function findTwins(table, r) {
    const key = TWIN_KEY[table];
    if (!key || !r.date || !num(r.amount)) return [];
    const t0 = new Date(r.date + 'T00:00:00').getTime();
    return rows(table).filter((x) => x.id !== r.id && x[key] === r[key] && Math.abs(num(x.amount) - num(r.amount)) < 0.5 &&
      String(num(x.km) || '') === String(num(r.km) || '') && x.date && Math.abs(new Date(x.date + 'T00:00:00').getTime() - t0) <= 10 * 864e5);
  }

  async function deleteRecord(table, id) {
    const def = TABLES[table];
    if (!confirm('Delete this ' + def.title.toLowerCase() + '? This cannot be undone.')) return;
    try {
      await removeRecord(table, id);
      toast(def.title + ' deleted');
      renderPage();
    } catch (e) {
      toast(e.message, true);
    }
  }

  function openSalaryPay(empId, month) {
    const emp = byId('Employees', empId);
    const s = salaryFor(emp, month);
    // salary only — expenses are paid with “Paid expense”
    const adv = round2(s.advances + (s.overIn || 0));
    const presets = { salaryMonth: month, employeeId: empId, baseSalary: s.base, expenses: 0, advances: adv, deduction: s.deduction };
    if (s.pay) openForm('SalaryPayments', Object.assign({}, s.pay, { baseSalary: s.base, expenses: 0, advances: adv, deduction: s.deduction }));
    else openForm('SalaryPayments', null, presets);
  }

  // ---------------------------------------------------------------------------
  // Views: login & password
  // ---------------------------------------------------------------------------
  const LOGO = 'assets/img/logo.png';
  const LEGACY_LOGO = /res\.cloudinary\.com\/diosq0s7w/;
  const COMPANY = () => (S.settings && S.settings.company && S.settings.company.name) || CFG.COMPANY || 'Urbane Living';
  function logoUrl(absolute) {
    const custom = S.settings && S.settings.company && S.settings.company.logoUrl;
    const url = custom && !LEGACY_LOGO.test(custom) ? custom : LOGO;
    return absolute ? new URL(url, location.href).href : url;
  }
  function brand() {
    return '<div class="brand"><img class="brand-logo" src="' + esc(logoUrl()) + '" alt="' + esc(COMPANY()) + '" onerror="this.outerHTML=\'<div class=&quot;brand-name&quot;>' + esc(COMPANY()) + '</div>\'"></div>';
  }
  function avatar(u, size) {
    size = size || 34;
    const st = 'width:' + size + 'px;height:' + size + 'px;font-size:' + Math.round(size * 0.38) + 'px';
    return u && u.photo ? '<img class="avatar" src="' + esc(u.photo) + '" alt="" style="' + st + ';object-fit:cover">' : '<div class="avatar" style="' + st + '">' + esc(initials(u && u.name)) + '</div>';
  }

  function renderLogin() {
    const notConfigured = !DEMO && !CFG.API_URL;
    $('#root').innerHTML = '<div class="login-wrap"><div class="login-card">' + brand() +
      '<form id="login-form" novalidate>' +
      '<label class="field">Email<input class="input" type="email" name="email" autocomplete="username" required placeholder="name@urbaneliving.in"></label>' +
      '<label class="field">Password<input class="input" type="password" name="password" autocomplete="current-password" required></label>' +
      '<div class="form-error hidden"></div>' +
      '<button class="btn primary" type="submit" style="height:42px"' + (notConfigured ? ' disabled' : '') + '>Log in</button>' +
      '</form>' +
      (notConfigured ? '<div class="notice"><b>Setup pending.</b> Deploy <code>apps-script/Code.gs</code> and paste the Web App URL into <code>assets/js/config.js</code>. To preview with sample data, open <a href="?demo=1">demo mode</a>.</div>' : '') +
      (DEMO ? '<div class="notice"><b>Demo mode</b> — sample data saved only in this browser. Log in with any member email (e.g. <code>accounts@urbaneliving.in</code>) and password <code>demo1234</code>.</div>' : '') +
      '</div></div>';
    const form = $('#login-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('.form-error', form);
      const btn = $('button', form);
      err.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Logging in…';
      try {
        const r = await api('login', { email: form.email.value, password: form.password.value });
        S.token = r.token;
        store.set('am_token', r.token);
        await start();
      } catch (ex) {
        err.textContent = ex.message;
        err.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = 'Log in';
      }
    });
  }

  function passwordForm(forced) {
    return '<form id="pw-form" novalidate style="display:flex;flex-direction:column;gap:14px;max-width:420px">' +
      (forced ? '<p class="muted" style="margin:0">Welcome, ' + esc(S.user.name) + '. Please set your own password to continue.</p>' : '') +
      '<label class="field">Current password<input class="input" type="password" name="old" autocomplete="current-password"></label>' +
      '<label class="field">New password<input class="input" type="password" name="new1" autocomplete="new-password"><span class="field-hint">At least 8 characters</span></label>' +
      '<label class="field">Confirm new password<input class="input" type="password" name="new2" autocomplete="new-password"></label>' +
      '<div class="form-error hidden"></div>' +
      '<div><button class="btn primary" type="submit">Update password</button></div></form>';
  }

  function bindPasswordForm(onDone) {
    const form = $('#pw-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('.form-error', form);
      err.classList.add('hidden');
      try {
        if (form.new1.value.length < 8) throw new Error('New password must be at least 8 characters');
        if (form.new1.value !== form.new2.value) throw new Error('New passwords do not match');
        await api('changePassword', { oldPassword: form.old.value, newPassword: form.new1.value });
        S.user.mustChange = false;
        toast('Password updated');
        form.reset();
        if (onDone) onDone();
      } catch (ex) {
        err.textContent = ex.message;
        err.classList.remove('hidden');
      }
    });
  }

  function renderForcedPassword() {
    $('#root').innerHTML = '<div class="login-wrap"><div class="login-card">' + brand() + '<h2 style="margin:22px 0 12px">Set a new password</h2>' + passwordForm(true) +
      '<button class="btn ghost sm" style="margin-top:12px" data-act="logout">Log out</button></div></div>';
    bindPasswordForm(() => { render(); autoAttendance(); });
  }

  // ---------------------------------------------------------------------------
  // Shell
  // ---------------------------------------------------------------------------
  // [page, label, icon, accounts-only]
  const NAV = [
    ['dashboard', 'Dashboard', 'dashboard', true],
    ['me', 'My account', 'salary', false],
    ['estimates', 'Estimates', 'estimate', false],
    ['clients', 'Clients', 'clients', false],
    ['office', 'Office expenses', 'office', true],
    ['moneyin', 'Money in & out', 'pay', true],
    ['accounts', 'Banks & cards', 'pay', true],
    ['salary', 'Employees & salary', 'salary', true],
    ['attendance', 'Attendance', 'attendance', false],
    ['sheet', 'Sheet data', 'sheet', true],
    ['settings', 'Settings', 'settings', false],
  ];
  const ACCOUNT_PAGES = ['dashboard', 'office', 'moneyin', 'moneyout', 'accounts', 'salary', 'employees', 'expenses', 'sheet', 'bank', 'missed'];
  const homePage = () => (seesAccounts() ? 'dashboard' : 'me');

  function route() {
    const parts = (location.hash.replace(/^#\/?/, '') || (S.user ? homePage() : 'dashboard')).split('/');
    return { page: parts[0], id: parts[1] ? decodeURIComponent(parts[1]) : '' };
  }

  function renderShell() {
    const u = S.user;
    $('#root').innerHTML = '<div class="shell">' +
      '<aside class="sidebar">' + brand() + '<nav class="nav">' +
      NAV.filter((n) => !n[3] || seesAccounts()).map((n) => {
        const badge = n[0] === 'attendance' ? (S.leaves || []).filter((r) => r.canDecide).length : n[0] === 'me' ? (S.pendingApprovals || []).length : 0;
        return '<a href="#/' + n[0] + '" data-nav="' + n[0] + '">' + icon(n[2]) + '<span>' + n[1] + '</span>' + (badge ? '<span class="nav-badge">' + badge + '</span>' : '') + '</a>';
      }).join('') + '</nav>' +
      '<div class="side-user"><a href="#/me" title="My account">' + avatar(u) + '</a><div class="who"><div style="font-weight:600">' + esc(u.name) + '</div><div class="small muted">' + esc(u.designation || u.role) + (DEMO ? ' · Demo' : '') + '</div></div>' +
      '<button class="btn ghost icon" title="Switch theme" data-act="theme">' + icon('moon') + '</button>' +
      '<button class="btn ghost icon" title="Log out" data-act="logout">' + icon('logout') + '</button></div>' +
      '</aside><div class="scrim" data-act="nav-close"></div>' +
      '<div class="main"><header class="topbar"><button class="btn ghost icon" data-act="nav-open" aria-label="Menu">' + icon('menu') + '</button>' + brand() + '</header>' +
      '<main class="content" id="page"></main></div></div>';
  }

  // The dashboard needs the Apps Script code from this same release.
  const NEEDED_API = '2026-12-17.1';
  const MIN_API = '2026-12-03.1'; // older than this: data would not load correctly
  function backendNotice() {
    if (DEMO || !S.user || !canWrite()) return '';
    const v = S.apiVersion || 'old';
    let h = '';
    if (!S.apiVersion || S.apiVersion < MIN_API) {
      h += '<div class="notice" style="margin:0 0 16px;border-color:#c00000"><b>Apps Script code is old (' + esc(v) + ').</b> Data from the Day Book will not load until it is updated: ' +
        'Google Sheet → Extensions → Apps Script → paste the new Code.gs → Save → Deploy → Manage deployments → ✏️ → Version: <b>New version</b> → Deploy. Then press Ctrl+Shift+R here.</div>';
    } else if (S.apiVersion < NEEDED_API) {
      h += '<div class="small muted" style="margin:0 0 12px">A newer Code.gs (' + esc(NEEDED_API) + ') is available — everything works; only the newest options (e.g. “Last working day”) need it. Paste it and deploy a New version when convenient.</div>';
    } else if (!rows('Clients').length || (S.settings.mirror || {}).lastError) {
      const m = S.settings.mirror || {};
      h += '<div class="notice" style="margin:0 0 16px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap"><div><b>' + (m.lastError ? 'Last Day Book sync failed: ' + esc(m.lastError) : 'No data from the Day Book yet.') + '</b>' +
        '<div class="small">' + (m.lastSync ? 'Last sync ' + esc(fmtStamp(m.lastSync)) + ' — ' + esc(m.lastResult || '') : 'It has not been read yet.') + '</div></div>' +
        '<button class="btn primary" data-act="daybook-sync">' + icon('refresh') + 'Read the Day Book now</button></div>';
    }
    return h;
  }

  function renderPage() {
    const page = $('#page');
    if (!page) return;
    const active = document.activeElement;
    const focusKey = active && active.dataset ? active.dataset.filter : null;
    const caret = focusKey && active.selectionStart !== undefined ? active.selectionStart : null;

    let r = route();
    if (ACCOUNT_PAGES.includes(r.page) && !seesAccounts()) { location.replace('#/' + homePage()); r = route(); }
    document.body.classList.remove('print-estimate');
    $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === r.page || ((r.page === 'employees' || r.page === 'expenses') && a.dataset.nav === 'salary')));
    const views = { dashboard: viewDashboard, clients: r.id ? viewClient : viewClients, office: viewOffice, moneyin: viewMoneyFlow, moneyout: () => { location.replace('#/moneyin'); return viewMoneyFlow(); }, accounts: viewAccounts, salary: viewSalary, employees: viewEmployee, expenses: () => { ui('salary').tab = 'expenses'; return viewSalary(); }, sheet: viewSheet, settings: viewSettings, estimates: viewEstimates, attendance: viewAttendance, me: viewMe };
    const fn = views[r.page] || views[homePage()];
    try {
      page.innerHTML = backendNotice() + fn(r.id);
    } catch (e) {
      console.error(e);
      page.innerHTML = '<div class="empty">Something went wrong: ' + esc(e.message) + '</div>';
    }
    if (fn.after) fn.after();

    if (focusKey) {
      const el = $('[data-filter="' + focusKey + '"]', page);
      if (el) {
        el.focus();
        if (caret !== null && el.setSelectionRange) try { el.setSelectionRange(caret, caret); } catch (e) { /* not a text input */ }
      }
    }
  }

  function pageHead(title, sub, actions) {
    return '<div class="page-head"><div><h1>' + title + '</h1>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + '</div>' +
      (actions ? '<div class="page-actions">' + actions + '</div>' : '') + '</div>';
  }

  function tabs(page, items, def) {
    const st = ui(page);
    if (!st.tab) st.tab = def || items[0][0];
    return '<div class="tabs" role="tablist">' + items.map((t) => '<button role="tab" data-act="tab" data-page="' + page + '" data-tab="' + t[0] + '" class="' + (st.tab === t[0] ? 'active' : '') + '">' + esc(t[1]) +
      (t[2] !== undefined ? '<span class="count">' + t[2] + '</span>' : '') + '</button>').join('') + '</div>';
  }

  // ---------------------------------------------------------------------------
  // Dashboard
  // ---------------------------------------------------------------------------
  function viewDashboard() {
    const st = ui('dashboard');
    const p = periodRange(st);
    const cf = cashFlow(p);
    const clients = rows('Clients').filter((c) => c.status !== 'Cancelled').map((c) => Object.assign({ c: c }, clientStats(c)));
    const dues = sum(clients.filter((x) => x.due > 0), 'due');
    const m = lastMonth(); // salary due now is for last month's work
    const sal = salaryEmployees(m).map((e) => salaryFor(e, m));
    const salPending = sum(sal.filter((s) => s.balance > 0), 'balance');
    const periodLabel = (PERIODS.find((x) => x[0] === st.period) || [])[1];

    let h = pageHead('Dashboard', esc(periodLabel) + (p.from ? ' · ' + fmtDate(p.from) + ' – ' + fmtDate(p.to) : ''),
      '<button class="btn" data-act="reload">' + icon('refresh') + 'Refresh</button>');
    h += approvalsCard();
    h += toCheckCard();
    h += '<div class="filters">' + periodControls('dashboard') + '</div>';
    if (canWrite()) {
      const likely = findDuplicates().filter((g) => g.likely);
      if (likely.length) h += '<div class="notice" style="margin:0 0 16px">⚠️ ' + plural(likely.reduce((a, g) => a + g.list.length - 1, 0), 'possible duplicate entry').replace('entrys', 'entries') + ' found. <a href="#/settings" data-act="go-dups"><b>Review and remove</b></a></div>';
    }
    h += '<div class="kpis">' +
      kpi('Received from clients', inr(cf.received), plural(rows('ClientPayments').filter((r) => inRange(r.date, p)).length, 'payment')) +
      '<a href="#/moneyin" style="color:inherit">' + kpi('Other money in', inr(cf.otherIn), cf.capital ? inr(cf.capital) + ' capital / loan' : 'capital, loan, refund…') + '</a>' +
      kpi('Total spent', inr(cf.out), 'Site work, office & salary') +
      kpi('Net cash flow', inr(cf.net), cf.net >= 0 ? 'More in than out' : 'More out than in', cf.net >= 0 ? 'good' : 'bad') +
      kpi('Client dues', inr(dues), clients.filter((x) => x.due > 0).length + ' clients still to pay', dues > 0 ? 'bad' : '') +
      kpi('Salary pending · ' + fmtMonth(m), inr(salPending), sal.filter((s) => s.balance > 0).length + ' employees') +
      '</div>';
    const ests = estLatestList().filter((r) => inRange(r.estimateDate, p));
    const activeUsers = S.users.filter((u) => u.status === 'Active').length;
    h += '<div class="kpis">' +
      '<a href="#/estimates" style="color:inherit">' + kpi('Estimates given', String(ests.length), inr(sum(ests, 'grandTotal')) + ' quoted') + '</a>' +
      kpi('Estimates approved', inr(sum(ests.filter((r) => r.status === 'Approved'), 'grandTotal')), plural(ests.filter((r) => r.status === 'Approved').length, 'estimate'), 'good') +
      (isAdmin() ? '<a href="#/attendance" style="color:inherit">' + kpi('In office today', (S.todayCount === undefined ? '…' : S.todayCount) + ' / ' + activeUsers, 'Members marked present') + '</a>' : '') +
      '</div>';

    h += '<div class="two-col">';
    h += '<div class="card"><div class="card-head"><h2>Money in vs money out</h2><div class="legend"><span><i style="background:var(--series-1)"></i>Received</span><span><i style="background:var(--series-2)"></i>Spent</span></div></div>' +
      '<div class="card-body"><div class="chart" id="flow-chart"></div><div class="small muted" style="margin-top:6px">Last 6 months up to ' + fmtMonth(p.to ? monthOf(p.to) > m ? m : monthOf(p.to) : m) + '</div></div></div>';

    const parts = [
      ['Labour (site)', cf.labour], ['Material (site)', cf.material], ['Other site costs', cf.workOther],
      ['Office expenses', cf.office], ['Salary paid', cf.salary], ['Advances given', cf.advances],
    ];
    const maxPart = Math.max.apply(null, parts.map((x) => x[1]).concat([1]));
    h += '<div class="card"><div class="card-head"><h2>Where the money went</h2></div><div class="card-body"><div style="display:flex;flex-direction:column;gap:12px">' +
      parts.map((x) => '<div><div style="display:flex;justify-content:space-between;gap:8px;font-size:13px"><span>' + x[0] + '</span><span class="num" style="font-weight:600">' + inr(x[1]) + '</span></div>' +
        '<div style="height:8px;background:var(--surface-2);border-radius:4px;margin-top:5px;overflow:hidden"><div style="height:100%;width:' + (x[1] / maxPart * 100).toFixed(1) + '%;background:var(--series-2);border-radius:4px"></div></div></div>').join('') +
      '</div></div></div>';
    h += '</div>';

    const topDues = clients.filter((x) => x.due > 0).sort((a, b) => b.due - a.due).slice(0, 6);
    h += '<div class="two-col">';
    h += '<div class="card"><div class="card-head"><h2>Clients with pending payment</h2><a href="#/clients">All clients →</a></div><div class="card-body">' +
      dataTable('dash-dues', [
        { k: 'name', l: 'Client', primary: true, v: (x) => x.c.name, f: (x) => esc(x.c.name) + '<div class="cell-sub">' + esc(x.c.workScope || x.c.projectType || '') + '</div>' },
        { k: 'approved', l: 'Approved', r: true, v: (x) => x.approved, f: (x) => inr(x.approved) },
        { k: 'received', l: 'Received', r: true, v: (x) => x.received, f: (x) => inr(x.received) },
        { k: 'due', l: 'Due', r: true, v: (x) => x.due, f: (x) => '<b class="neg">' + inr(x.due) + '</b>' },
      ], topDues.map((x) => Object.assign({ id: x.c.id }, x)), { onRow: 'open-client', empty: 'No pending dues 🎉' }) + '</div></div>';

    const feed = [];
    rows('ClientPayments').forEach((r) => feed.push([r, 'Received', clientName(r.clientId), r.amount, 'pos']));
    rows('MoneyIn').forEach((r) => feed.push([r, 'Money in', (r.fromName || empName(r.employeeId)) + ' · ' + r.type, r.amount, 'pos']));
    rows('MoneyOut').forEach((r) => feed.push([r, 'Money out', (r.toName || empName(r.employeeId)) + ' · ' + r.type, r.amount, 'neg']));
    rows('ClientWork').forEach((r) => feed.push([r, r.costType, clientName(r.clientId) + (r.description ? ' · ' + r.description : ''), r.amount, 'neg']));
    rows('OfficeExpenses').forEach((r) => feed.push([r, 'Office', r.category + (r.description ? ' · ' + r.description : ''), r.amount, 'neg']));
    rows('EmployeeExpenses').forEach((r) => feed.push([r, 'Emp. expense', empName(r.employeeId) + ' · ' + r.expenseType, r.amount, 'neg']));
    rows('SalaryAdvances').forEach((r) => feed.push([r, 'Advance', empName(r.employeeId), r.amount, 'neg']));
    rows('SalaryPayments').forEach((r) => feed.push([r, 'Salary', empName(r.employeeId) + ' · ' + fmtMonth(r.salaryMonth), r.paidAmount, 'neg']));
    feed.sort((a, b) => String(b[0].date || b[0].paidDate).localeCompare(String(a[0].date || a[0].paidDate)) || String(b[0].createdAt).localeCompare(String(a[0].createdAt)));
    h += '<div class="card"><div class="card-head"><h2>Recent entries</h2></div><div class="card-body">' +
      (feed.length ? '<div style="display:flex;flex-direction:column">' + feed.slice(0, 8).map((f) =>
        '<div style="display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid var(--border)"><div style="min-width:0"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><span class="badge">' + esc(f[1]) + '</span> ' + esc(f[2]) + '</div>' +
        '<div class="cell-sub">' + esc(fmtDate(f[0].date || f[0].paidDate)) + ' · by ' + esc(userName(f[0].createdBy)) + '</div></div><div class="num ' + f[4] + '" style="font-weight:600">' + inr(f[3]) + '</div></div>').join('') + '</div>'
        : '<div class="empty">No entries yet</div>') + '</div></div>';
    h += '</div>';
    return h;
  }
  viewDashboard.after = function () {
    if (isAdmin() && S.todayFetched !== today()) {
      S.todayFetched = today();
      api('attendanceList', { from: today(), to: today() }).then((r) => {
        S.todayCount = r.rows.filter((x) => ['Present', 'Late', 'Half Day'].includes(x.status)).length;
        if (route().page === 'dashboard') renderPage();
      }).catch(() => { S.todayFetched = null; });
    }
    const st = ui('dashboard');
    const p = periodRange(st);
    const m = thisMonth();
    const endM = p.to && monthOf(p.to) < m ? monthOf(p.to) : m;
    const months = [];
    for (let i = 5; i >= 0; i--) months.push(addMonths(endM, -i));
    const series = months.map((mm) => {
      const cf = cashFlow({ from: mm + '-01', to: monthEnd(mm) });
      return { m: mm, in: cf.received + cf.otherIn, out: cf.out };
    });
    drawFlowChart($('#flow-chart'), series);
  };

  function drawFlowChart(el, series) {
    if (!el) return;
    const W = Math.max(300, Math.round(el.clientWidth) || 640);
    const H = W < 500 ? 220 : 260;
    const padL = 48;
    const padB = 28;
    const padT = 10;
    const innerW = W - padL - 8;
    const innerH = H - padB - padT;
    const max = Math.max.apply(null, series.map((s) => Math.max(s.in, s.out)).concat([1]));
    const step = niceStep(max / 4);
    const top = Math.ceil(max / step) * step || 1;
    const y = (v) => padT + innerH - (v / top) * innerH;
    const group = innerW / series.length;
    const bw = Math.min(26, group * 0.3);
    let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Monthly money received versus spent">';
    for (let v = 0; v <= top + 1e-9; v += step) {
      svg += '<line class="grid-line" x1="' + padL + '" x2="' + (W - 8) + '" y1="' + y(v) + '" y2="' + y(v) + '"/>' +
        '<text class="axis-label" x="' + (padL - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + inrShort(v) + '</text>';
    }
    const bar = (x, v, cls) => {
      const h = Math.max(0, (v / top) * innerH);
      if (h < 0.5) return '';
      const r = Math.min(4, h);
      const yy = padT + innerH - h;
      return '<path class="' + cls + '" d="M' + x + ',' + (padT + innerH) + 'V' + (yy + r) + 'Q' + x + ',' + yy + ' ' + (x + r) + ',' + yy + 'H' + (x + bw - r) + 'Q' + (x + bw) + ',' + yy + ' ' + (x + bw) + ',' + (yy + r) + 'V' + (padT + innerH) + 'Z"/>';
    };
    series.forEach((s, i) => {
      const cx = padL + group * i + group / 2;
      svg += bar(cx - bw - 1, s.in, 'bar-in') + bar(cx + 1, s.out, 'bar-out');
      svg += '<text class="axis-label" x="' + cx + '" y="' + (H - 8) + '" text-anchor="middle">' + new Date(s.m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short' }) + '</text>';
      svg += '<rect class="hit" data-i="' + i + '" x="' + (padL + group * i) + '" y="' + padT + '" width="' + group + '" height="' + innerH + '"/>';
    });
    svg += '</svg><div class="tooltip hidden"></div>';
    el.innerHTML = svg;
    const tip = $('.tooltip', el);
    const svgEl = $('svg', el);
    const show = (target) => {
      const s = series[Number(target.dataset.i)];
      tip.innerHTML = '<div style="font-weight:600;margin-bottom:4px">' + fmtMonth(s.m) + '</div>' +
        '<div class="row"><span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:var(--series-1);margin-right:6px"></i>Received</span><b class="num">' + inr(s.in) + '</b></div>' +
        '<div class="row"><span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:var(--series-2);margin-right:6px"></i>Spent</span><b class="num">' + inr(s.out) + '</b></div>' +
        '<div class="row" style="border-top:1px solid var(--border);margin-top:4px;padding-top:4px"><span>Net</span><b class="num ' + (s.in - s.out >= 0 ? 'pos' : 'neg') + '">' + inr(s.in - s.out) + '</b></div>';
      tip.classList.remove('hidden');
      const box = el.getBoundingClientRect();
      const rb = target.getBoundingClientRect();
      const scale = svgEl.getBoundingClientRect().width / W;
      let left = rb.left - box.left + rb.width / 2 - tip.offsetWidth / 2;
      left = Math.max(0, Math.min(left, box.width - tip.offsetWidth));
      tip.style.left = left + 'px';
      tip.style.top = Math.max(0, padT * scale - 4) + 'px';
    };
    $$('.hit', el).forEach((r) => {
      r.addEventListener('mouseenter', () => show(r));
      r.addEventListener('click', () => show(r));
      r.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    });
  }

  function niceStep(raw) {
    if (raw <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  // ---------------------------------------------------------------------------
  // Clients
  // ---------------------------------------------------------------------------
  function viewClients() {
    const st = ui('clients');
    if (!seesAccounts()) {
      // Designers / sales: client profiles and files, never amounts
      const cl = rows('Clients').filter((c) => (!st.status || c.status === st.status) && matchQ('clients', c.name, c.clientCode, c.city, c.siteAddress, c.workScope));
      let h = pageHead('Clients', cl.length + ' clients — open one to upload a design or an estimate for approval', '');
      h += '<div class="filters">' + searchFilter('clients', 'Search name, code, site…') + selectFilter('clients', 'status', 'All statuses', ['Ongoing', 'Completed', 'On hold', 'Cancelled']) + '</div>';
      return h + '<div class="card">' + dataTable('clients-lite', [
        { k: 'name', l: 'Client', primary: true, f: (c) => '<b>' + esc(c.name) + '</b><div class="cell-sub">' + esc([c.clientCode, c.city, c.workScope].filter(Boolean).join(' · ')) + '</div>' },
        { k: 'siteAddress', l: 'Site', f: (c) => esc(c.siteAddress || '') },
        { k: 'status', l: 'Status', f: (c) => statusBadge(c.status) },
      ], cl, { onRow: 'open-client', sort: { k: 'name', dir: 'asc' }, empty: 'No clients yet' }) + '</div>';
    }
    const all = rows('Clients').map((c) => Object.assign({ id: c.id, c: c }, clientStats(c)));
    const filtered = all.filter((x) => (!st.status || x.c.status === st.status) && (!st.projectType || x.c.projectType === st.projectType) &&
      matchQ('clients', x.c.name, x.c.clientCode, x.c.phone, x.c.city, x.c.siteAddress, x.c.workScope, x.c.estimateRef));
    const active = filtered.filter((x) => x.c.status !== 'Cancelled');

    let h = pageHead('Clients', all.length + ' clients · ' + all.filter((x) => x.c.status === 'Ongoing').length + ' ongoing', csvBtn('clients') + addBtn('Clients', 'New client'));
    h += '<div class="kpis">' +
      kpi('Approved value', inr(sum(active, 'approved'))) +
      kpi('Received', inr(sum(active, 'received'))) +
      kpi('Due from clients', inr(sum(active.filter((x) => x.due > 0), 'due')), '', 'bad') +
      kpi('Site cost (labour + material)', inr(sum(active, 'cost'))) +
      '</div>';
    h += '<div class="filters">' + searchFilter('clients', 'Search name, code, phone, site…') +
      selectFilter('clients', 'status', 'All statuses', list('clientStatus')) +
      selectFilter('clients', 'projectType', 'All project types', list('projectTypes')) + '</div>';
    h += '<div class="card">' + dataTable('clients', [
      { k: 'name', l: 'Client', primary: true, v: (x) => x.c.name, f: (x) => '<b>' + esc(x.c.name) + '</b><div class="cell-sub">' + esc([x.c.clientCode, x.c.city, x.c.workScope].filter(Boolean).join(' · ')) + '</div>' },
      { k: 'status', l: 'Status', v: (x) => x.c.status, f: (x) => statusBadge(x.c.status) },
      { k: 'approved', l: 'Approved', r: true, total: true, v: (x) => x.approved, f: (x) => inr(x.approved) },
      { k: 'cost', l: 'Site cost', r: true, total: true, v: (x) => x.cost, f: (x) => inr(x.cost) },
      { k: 'received', l: 'Received', r: true, total: true, v: (x) => x.received, f: (x) => inr(x.received) },
      { k: 'due', l: 'Due', r: true, total: true, v: (x) => x.due, f: (x) => '<span class="' + (x.due > 0 ? 'neg' : '') + '">' + inr(x.due) + '</span>' },
      { k: 'cash', l: 'Received − spent', r: true, total: true, v: (x) => x.received - x.cost, f: (x) => '<span class="' + (x.received - x.cost < 0 ? 'neg' : 'pos') + '">' + inr(x.received - x.cost) + '</span>' },
    ], filtered, { onRow: 'open-client', name: 'Clients', sort: { k: 'name', dir: 'asc' }, empty: all.length ? 'No clients match the filters' : 'No clients yet — add your first client' }) + '</div>';
    return h;
  }

  function viewClient(id) {
    const c = byId('Clients', id);
    if (!c) return '<a class="back" href="#/clients">' + icon('back') + 'Clients</a><div class="empty">Client not found</div>';
    const s = clientStats(c);
    if (ui('client').id !== id) S.ui.client = { id: id, tab: 'work' };
    const st = ui('client');

    let h = '<a class="back no-print" href="#/clients">' + icon('back') + 'Clients</a>';
    h += '<div class="card" style="margin-bottom:16px"><div class="detail-head"><div><h1>' + esc(c.name) + ' ' + statusBadge(c.status) + '</h1><div class="detail-meta">' +
      [c.clientCode, c.phone && '📞 ' + c.phone, c.projectType, c.workScope, c.estimateRef && 'Estimate ' + c.estimateRef, c.startDate && 'Started ' + fmtDate(c.startDate)]
        .filter(Boolean).map((x) => '<span>' + esc(x) + '</span>').join('') + '</div>' +
      (c.siteAddress ? '<div class="small muted" style="margin-top:6px">' + esc(c.siteAddress) + '</div>' : '') + '</div>' +
      '<div class="page-actions">' + (() => { const ev = c.estimateRef && estVersions(c.estimateRef); return ev && ev.length ? '<a class="btn" href="#/estimates/' + encodeURIComponent(ev[ev.length - 1].id) + '">' + icon('estimate') + 'Estimate</a>' : ''; })() +
      (canWrite() ? '<button class="btn" data-act="edit" data-t="Clients" data-id="' + esc(c.id) + '">' + icon('edit') + 'Edit</button>' : '') +
      '<button class="btn" data-act="print">' + icon('print') + 'Print</button></div></div></div>';

    if (!seesAccounts()) {
      st.tab = 'docs';
      const linkedMine = clientEstimates(c);
      if (linkedMine.length) h += '<h2 style="margin:0 0 10px">Estimates</h2><div class="card" style="margin-bottom:16px">' + dataTable('client-est', [
        { k: 'estimateNo', l: 'Estimate', primary: true, f: (r) => '<b>' + esc(r.estimateNo) + '</b>' },
        { k: 'estimateDate', l: 'Date', f: (r) => esc(fmtDate(r.estimateDate)) },
        { k: 'status', l: 'Status', f: (r) => statusBadge(r.status) },
      ], linkedMine, { onRow: 'open-est' }) + '</div>';
      return h + '<h2 style="margin:0 0 10px">Designs, estimates and files</h2><p class="small muted" style="margin-top:0">Upload the design or estimate here. It goes to the VP Sales and Admin for final approval, and you get an email when they decide.</p>' + docsPanel('c:' + c.id, true);
    }
    h += '<div class="kpis">' +
      kpi('Approved estimate', inr(s.approved)) +
      kpi('Received', inr(s.received), plural(s.pays.length, 'payment'), 'good') +
      kpi('Due from client', s.approved ? inr(s.due) : '—', s.approved ? (s.due < 0 ? 'received more than approved' : Math.round(s.received / s.approved * 100) + '% collected') : 'Set the approved amount (Edit) to see what is due', s.due > 0 ? 'bad' : '') +
      kpi('Site cost', inr(s.cost), 'Labour ' + inr(s.labour) + ' · Material ' + inr(s.material)) +
      kpi('Margin', inr(s.margin), s.approved ? Math.round(s.margin / s.approved * 100) + '% of approved' : 'received − site cost (no approved amount yet)', s.margin >= 0 ? 'good' : 'bad') +
      '</div>';

    h += moneyFlowHtml(s);
    const pre = { clientId: c.id };
    h += '<div class="page-actions" style="margin-bottom:12px">' + addBtn('ClientWork', 'Add labour / material', pre) + addBtn('ClientPayments', 'Add payment received', pre) + '</div>';
    const linkedEst = clientEstimates(c);
    h += tabs('client', [['work', 'Labour & material', s.work.length], ['payments', 'Payments received', s.pays.length], ['ledger', 'Statement'], ['docs', 'Estimates & designs', linkedEst.length + ((S.docs['c:' + c.id] || []).length)]], 'work');

    if (st.tab === 'work') {
      const work = s.work.filter((w) => (!st.costType || w.costType === st.costType) && (!st.workType || w.workType === st.workType) &&
        matchQ('client', w.description, w.vendor, w.billNo, w.notes));
      h += '<div class="filters">' + searchFilter('client', 'Search description, vendor, bill…') + selectFilter('client', 'costType', 'All cost types', usedOpts(s.work, 'costType', st.costType)) +
        selectFilter('client', 'workType', 'All work types', usedOpts(s.work, 'workType', st.workType)) + csvBtn('client-work') + '</div>';
      h += '<div class="card">' + dataTable('client-work', [
        { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
        { k: 'description', l: 'Description', primary: true, f: (r) => esc(r.description || r.workType || r.costType) + billLink(r) + '<div class="cell-sub">' + esc([r.workType, r.vendor, r.billNo && 'Bill ' + r.billNo].filter(Boolean).join(' · ')) + '</div>' },
        { k: 'costType', l: 'Type', f: (r) => '<span class="badge">' + esc(r.costType) + '</span>' },
        { k: 'qty', l: 'Qty × Rate', r: true, f: (r) => r.qty ? esc(r.qty + ' ' + (r.unit || '')) + ' × ' + inr(r.rate) : '' },
        { k: 'vendorPaid', l: 'Vendor', f: (r) => statusBadge(r.vendorPaid) },
        { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
      ], work, { actions: (r) => rowActions('ClientWork', r), name: c.name + ' work', sort: { k: 'date', dir: 'desc' }, empty: 'No labour or material entries yet' }) + '</div>';
      if (s.unpaidVendor) h += '<p class="small muted">Unpaid to vendors: <b class="neg">' + inr(s.unpaidVendor) + '</b></p>';
    } else if (st.tab === 'docs') {
      const free = estLatestList().filter((r) => !r.clientId && !linkedEst.some((x) => x.estimateNo === r.estimateNo));
      h += '<h2 style="margin:0 0 10px">Estimates</h2><div class="card" style="margin-bottom:16px">' + dataTable('client-est', [
        { k: 'estimateNo', l: 'Estimate', primary: true, f: (r) => '<b>' + esc(r.estimateNo) + '</b> <span class="badge">' + (r.version === 1 ? 'Original' : 'V' + (r.version - 1)) + '</span>' },
        { k: 'estimateDate', l: 'Date', f: (r) => esc(fmtDate(r.estimateDate)) },
        { k: 'grandTotal', l: 'Total', r: true, v: (r) => num(r.grandTotal), f: (r) => (num(r.grandTotal) ? inr(r.grandTotal) : 'As actual') },
        { k: 'status', l: 'Status', f: (r) => statusBadge(r.status) },
        { k: 'createdBy', l: 'By', f: (r) => esc(userName(r.createdBy)) },
      ], linkedEst, { onRow: 'open-est', empty: 'No estimate linked yet' }) + '</div>';
      if (canWrite() && free.length) {
        h += '<div class="filters"><select class="input" id="link-est" style="flex:1;max-width:460px"><option value="">Link a saved estimate…</option>' +
          free.sort((a, b) => String(b.estimateDate).localeCompare(String(a.estimateDate))).map((r) => '<option value="' + esc(r.estimateNo) + '">' + esc(r.estimateNo + ' · ' + r.clientName + ' · ' + (num(r.grandTotal) ? inr(r.grandTotal) : 'As actual')) + '</option>').join('') +
          '</select><button class="btn" data-act="client-link-est" data-id="' + esc(c.id) + '">Link</button></div>';
      }
      h += '<h2 style="margin:16px 0 10px">Files — estimates, approved designs, agreements</h2>' + docsPanel('c:' + c.id, canWrite());
    } else if (st.tab === 'payments') {
      h += '<div class="filters">' + csvBtn('client-pay') + '</div>';
      h += '<div class="card">' + dataTable('client-pay', [
        { k: 'date', l: 'Date', primary: true, f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
        { k: 'mode', l: 'Mode', f: (r) => esc(r.mode) },
        { k: 'reference', l: 'Reference', f: (r) => esc(r.reference) + (r.notes ? '<div class="cell-sub">' + esc(r.notes) + '</div>' : '') },
        { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => '<span class="pos">' + inr(r.amount) + '</span>' },
      ], s.pays, { actions: (r) => rowActions('ClientPayments', r), name: c.name + ' payments', sort: { k: 'date', dir: 'desc' }, empty: 'No payments received yet' }) + '</div>';
    } else {
      const items = s.pays.map((p) => ({ id: p.id, date: p.date, what: 'Payment received' + (p.mode ? ' (' + p.mode + ')' : ''), sub: p.reference, inAmt: num(p.amount), outAmt: 0, at: p.createdAt }))
        .concat(s.work.map((w) => ({ id: w.id, date: w.date, what: w.costType + (w.description ? ' — ' + w.description : ''), sub: w.vendor, inAmt: 0, outAmt: num(w.amount), at: w.createdAt })))
        .sort((a, b) => a.date.localeCompare(b.date) || String(a.at).localeCompare(String(b.at)));
      let bal = 0;
      items.forEach((i) => { bal += i.inAmt - i.outAmt; i.bal = bal; });
      h += '<div class="filters">' + csvBtn('client-ledger') + '</div>';
      h += '<div class="card">' + dataTable('client-ledger', [
        { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
        { k: 'what', l: 'Particulars', primary: true, f: (r) => esc(r.what) + (r.sub ? '<div class="cell-sub">' + esc(r.sub) + '</div>' : '') },
        { k: 'inAmt', l: 'Received', r: true, total: true, v: (r) => r.inAmt, f: (r) => r.inAmt ? '<span class="pos">' + inr(r.inAmt) + '</span>' : '' },
        { k: 'outAmt', l: 'Spent', r: true, total: true, v: (r) => r.outAmt, f: (r) => r.outAmt ? inr(r.outAmt) : '' },
        { k: 'bal', l: 'Balance', r: true, v: (r) => r.bal, f: (r) => '<span class="' + (r.bal < 0 ? 'neg' : 'pos') + '">' + inr(r.bal) + '</span>' },
      ], items, { name: c.name + ' statement', empty: 'Nothing recorded for this client yet' }) + '</div>';
      h += '<p class="small muted">Balance = money received from the client minus money spent on this site so far.</p>';
    }
    return h;
  }

  // ---------------------------------------------------------------------------
  // Office expenses
  // ---------------------------------------------------------------------------
  // Money in from anyone but a client: owner's capital, loans, refunds, advances given back, other income.
  // Every rupee in or out, with the bank / card / cash it went through (entries typed in the dashboard and synced ones).
  function moneyMoves() {
    const out = [];
    const add = (t, r, date, amt, dir, text, link, who, acct) => {
      if (!date || !num(amt)) return;
      out.push({ id: t + ':' + r.id + (acct ? ':in' : ''), t: t, rec: r, date: date, amount: num(amt), dir: dir, account: acct || accountOf(r), text: text, link: link, who: who || '', at: r.createdAt || '' });
    };
    const emp = (id) => '#/employees/' + encodeURIComponent(id);
    rows('ClientPayments').forEach((r) => add('ClientPayments', r, r.date, r.amount, 1, 'From client ' + clientName(r.clientId) + (r.reference ? ' · ' + r.reference : ''), '#/clients/' + encodeURIComponent(r.clientId)));
    rows('MoneyIn').forEach((r) => add('MoneyIn', r, r.date, r.amount, 1, r.type + ' from ' + (r.fromName || empName(r.employeeId)) + (r.reference ? ' · ' + r.reference : ''), '#/moneyin', r.employeeId));
    rows('ClientWork').filter((r) => r.vendorPaid !== 'Unpaid').forEach((r) => add('ClientWork', r, r.date, r.amount, -1, [r.vendor || r.costType, clientName(r.clientId), r.description].filter(Boolean).join(' · '), '#/clients/' + encodeURIComponent(r.clientId)));
    rows('OfficeExpenses').forEach((r) => add('OfficeExpenses', r, r.date, r.amount, -1, 'Office · ' + [r.category, r.description, r.paidTo].filter(Boolean).join(' · '), '#/office'));
    rows('SalaryAdvances').forEach((r) => add('SalaryAdvances', r, r.date, r.amount, -1, 'Advance to ' + empName(r.employeeId), emp(r.employeeId), r.employeeId));
    rows('SalaryPayments').forEach((r) => add('SalaryPayments', r, r.paidDate, r.paidAmount, -1, 'Salary ' + fmtMonth(r.salaryMonth) + ' to ' + empName(r.employeeId), emp(r.employeeId), r.employeeId));
    rows('ExpensePayments').forEach((r) => add('ExpensePayments', r, r.date, r.amount, -1, 'Expenses paid to ' + empName(r.employeeId), emp(r.employeeId), r.employeeId));
    rows('MoneyOut').forEach((r) => {
      add('MoneyOut', r, r.date, r.amount, -1, r.type + ' · ' + (r.employeeId ? empName(r.employeeId) : r.toAccount || r.toName || '') + (r.reference ? ' · ' + r.reference : ''), '#/moneyin', r.employeeId);
      if (outTransfer(r.type) && r.toAccount) add('MoneyOut', r, r.date, r.amount, 1, 'Transfer from ' + accountOf(r) + (r.reference ? ' · ' + r.reference : ''), '#/moneyin', '', r.toAccount);
    });
    // same day: in the order entered (imports keep the statement's order and time)
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.at.localeCompare(b.at) || (b.dir - a.dir));
  }

  // One page per bank / card / cash: date-wise in and out with a running balance, to tick off against the statement.
  function viewAccounts() {
    const st = ui('accounts');
    const accs = list('payAccounts').slice();
    const all = moneyMoves();
    all.forEach((x) => { if (!accs.includes(x.account)) accs.push(x.account); });
    if (!accs.includes(st.acc)) st.acc = accs[0];
    const acc = st.acc;
    const company = isCompanyAcc(acc);
    const open = ((S.settings || {}).accountOpening || {})[acc] || { date: '', amount: 0 };
    const mine = all.filter((x) => x.account === acc);
    const counted = mine.filter((x) => !open.date || x.date >= open.date);
    const before = mine.length - counted.length;
    let run = num(open.amount);
    const withRun = counted.map((x, i) => { run = round2(run + x.dir * x.amount); return Object.assign({ n: i, run: run }, x); });
    const p = periodRange(st);
    const shown = withRun.filter((x) => inRange(x.date, p)).filter((x) => (!st.dir || String(x.dir) === st.dir) && matchQ('accounts', x.text, x.date, x.t));
    const startBal = round2(num(open.amount) + withRun.filter((x) => p.from && x.date < p.from).reduce((a, x) => a + x.dir * x.amount, 0));
    const inP = withRun.filter((x) => inRange(x.date, p));
    const tin = round2(inP.filter((x) => x.dir > 0).reduce((a, x) => a + x.amount, 0));
    const tout = round2(inP.filter((x) => x.dir < 0).reduce((a, x) => a + x.amount, 0));
    const close = round2(startBal + tin - tout);
    const TNAME = { ClientPayments: 'Client payment', MoneyIn: 'Money in', MoneyOut: 'Money out', ClientWork: 'Site cost', OfficeExpenses: 'Office', SalaryAdvances: 'Advance', SalaryPayments: 'Salary', ExpensePayments: 'Paid expense' };
    let h = pageHead('Banks & cards', 'Every entry, by the bank / card / cash it went through — tick each line off against the statement. Choose “Paid from / Received in” on each entry; the last one used is offered next time.', csvBtn('accounts'));
    h += '<div class="tabs" role="tablist">' + accs.map((a) => '<button role="tab" data-act="acc-tab" data-acc="' + esc(a) + '" class="' + (a === acc ? 'active' : '') + '">' + esc(a) +
      '<span class="count">' + all.filter((x) => x.account === a).length + '</span></button>').join('') + '</div>';
    h += '<div class="card" style="margin-bottom:12px"><div class="card-body"><div class="filters" style="margin:0;align-items:flex-end">' +
      '<label class="field" style="margin:0">Opening balance date<input class="input" type="date" id="acc-open-date" value="' + esc(open.date || '') + '"' + (canWrite() ? '' : ' disabled') + '></label>' +
      '<label class="field" style="margin:0">' + (company ? 'Opening balance (₹) as per statement' : 'Already owed to him on that date (₹)') + '<input class="input" type="number" step="0.01" id="acc-open-amt" value="' + esc(String(num(open.amount) || '')) + '"' + (canWrite() ? '' : ' disabled') + '></label>' +
      (canWrite() ? '<button class="btn" data-act="acc-open">Save opening</button>' : '') + '</div>' +
      '<p class="small muted" style="margin:8px 0 0">' + (company ? 'Balance = opening + money in − money out. It should match the statement’s balance on the same date.' : 'Money ' + esc(acc.split(/\s+—\s+/)[0]) + ' paid for the company from this account / card (out), less company money that came into it (in). It also shows in his “Account with the company”.') +
      (before ? ' <b>' + before + ' entr' + (before === 1 ? 'y is' : 'ies are') + ' before the opening date and not counted.</b>' : '') + '</p></div></div>';
    h += '<div class="filters">' + periodControls('accounts', 'this-fy') + searchFilter('accounts', 'Search…') + selectFilter('accounts', 'dir', 'In and out', [['1', 'Money in'], ['-1', 'Money out']]) + '</div>';
    h += '<div class="kpis" style="margin-bottom:12px">' + kpi('Opening' + (p.from ? ' on ' + fmtDate(p.from) : ''), inr(startBal)) + kpi('Money in', inr(tin), inP.filter((x) => x.dir > 0).length + ' entries', 'good') +
      kpi('Money out', inr(tout), inP.filter((x) => x.dir < 0).length + ' entries') + kpi(company ? 'Closing balance' : 'Net paid for company', inr(company ? close : -close), p.to ? 'on ' + fmtDate(p.to < today() ? p.to : today()) : '') + '</div>';
    h += '<div class="card">' + dataTable('accounts', [
      { k: 'date', l: 'Date', v: (x) => x.date + String(x.n).padStart(6, '0'), f: (x) => esc(fmtDate(x.date)), csv: (x) => x.date },
      { k: 'text', l: 'Details', primary: true, f: (x) => '<a href="' + x.link + '">' + esc(x.text) + '</a><div class="cell-sub">' + esc(TNAME[x.t] || x.t) + (x.rec.mode ? ' · ' + esc(x.rec.mode) : '') + (/\[daybook\]/.test(x.rec.notes || '') ? ' · from the sheet' : '') + '</div>', csv: (x) => x.text },
      { k: 'in', l: 'In', r: true, total: true, v: (x) => (x.dir > 0 ? x.amount : 0), f: (x) => (x.dir > 0 ? '<span class="pos">' + inr(x.amount) + '</span>' : '') },
      { k: 'out', l: 'Out', r: true, total: true, v: (x) => (x.dir < 0 ? x.amount : 0), f: (x) => (x.dir < 0 ? '<span class="neg">' + inr(x.amount) + '</span>' : '') },
      { k: 'run', l: 'Balance', r: true, v: (x) => x.run, f: (x) => inr(x.run) },
    ], shown, { actions: (x) => rowActions(x.t, x.rec), name: acc, sort: { k: 'date', dir: 'asc' }, empty: 'No entries in this period' }) + '</div>';
    return h;
  }

  // Every rupee that came in and went out (all accounts), in one place: clients, owners, costs, salary, transfers.
  function viewMoneyFlow() {
    const st = ui('moneyin');
    const p = periodRange(st);
    const KIND = { ClientPayments: 'Client payment', MoneyIn: 'Money in (owner, loan, refund…)', ClientWork: 'Site cost', OfficeExpenses: 'Office expense', SalaryPayments: 'Salary', SalaryAdvances: 'Advance', ExpensePayments: 'Paid expense', MoneyOut: 'Money out (drawings, loan…)' };
    const isTr = (x) => x.t === 'MoneyOut' && outTransfer(x.rec.type);
    const all = moneyMoves().filter((x) => inRange(x.date, p) && (!st.acc || x.account === st.acc));
    // a transfer between own accounts is neither in nor out for the company (shown when one account is chosen)
    // the totals follow the type and search filters too; "Money in / out" only narrows the list
    const counted = all.filter((x) => (st.acc || !isTr(x)) && (!st.kind || x.t === st.kind) && matchQ('moneyin', x.text, x.account, x.rec.notes, x.rec.mode, KIND[x.t]));
    const shown = counted.filter((x) => !st.dir || String(x.dir) === st.dir);
    const tin = round2(counted.filter((x) => x.dir > 0).reduce((a, x) => a + x.amount, 0));
    const tout = round2(counted.filter((x) => x.dir < 0).reduce((a, x) => a + x.amount, 0));
    const by = {};
    counted.forEach((x) => { const k = isTr(x) ? 'Transfer' : KIND[x.t]; by[k] = by[k] || [0, x.dir]; by[k][0] += x.amount; });
    const accs = list('payAccounts').slice();
    moneyMoves().forEach((x) => { if (!accs.includes(x.account)) accs.push(x.account); });
    let h = pageHead('Money in & out', 'Everything that came in and went out — clients, owners, site costs, office, salary — from every bank, card and cash. Choose an account to see only that one.',
      csvBtn('moneyflow') + addBtn('MoneyOut', 'Money paid out') + addBtn('MoneyIn', 'Money received'));
    h += '<div class="filters">' + periodControls('moneyin', 'this-fy') + searchFilter('moneyin', 'Search…') +
      selectFilter('moneyin', 'acc', 'All accounts', accs.map((a) => [a, a])) + selectFilter('moneyin', 'dir', 'In and out', [['1', 'Money in'], ['-1', 'Money out']]) +
      selectFilter('moneyin', 'kind', 'All types', Object.keys(KIND).map((k) => [k, KIND[k]])) + '</div>';
    h += '<div class="kpis" style="margin-bottom:12px">' + kpi('Total in', inr(tin), counted.filter((x) => x.dir > 0).length + ' entries', 'good') +
      kpi('Total out', inr(tout), counted.filter((x) => x.dir < 0).length + ' entries') +
      kpi('Net', inr(round2(tin - tout)), tin >= tout ? 'more in than out' : 'more out than in', tin >= tout ? 'good' : 'bad') + '</div>';
    const chip = (k) => '<div class="chip"><span class="k">' + esc(k) + '</span><span class="v num ' + (by[k][1] > 0 ? 'pos' : '') + '">' + inr(by[k][0]) + '</span></div>';
    const ks = Object.keys(by).sort((a, b) => by[b][0] - by[a][0]);
    h += '<div class="chips"><span class="small muted" style="align-self:center">In:</span>' + ks.filter((k) => by[k][1] > 0).map(chip).join('') + '</div>';
    h += '<div class="chips"><span class="small muted" style="align-self:center">Out:</span>' + ks.filter((k) => by[k][1] < 0).map(chip).join('') + '</div>';
    h += '<div class="card">' + dataTable('moneyflow', [
      { k: 'date', l: 'Date', v: (x) => x.date + x.at, f: (x) => esc(fmtDate(x.date)), csv: (x) => x.date },
      { k: 'text', l: 'Details', primary: true, f: (x) => '<a href="' + x.link + '">' + esc(x.text) + '</a>' + (x.rec.notes ? '<div class="cell-sub">' + esc(String(x.rec.notes).replace(/\s*\[(daybook|import:[^\]]*)\]\s*/g, ' ')) + '</div>' : ''), csv: (x) => x.text },
      { k: 'kind', l: 'Type', v: (x) => KIND[x.t], f: (x) => '<span class="badge">' + esc(isTr(x) ? 'Transfer' : KIND[x.t]) + '</span>' },
      { k: 'account', l: 'Account', f: (x) => esc(x.account) + (x.rec.mode ? '<div class="cell-sub">' + esc(x.rec.mode) + '</div>' : '') },
      { k: 'in', l: 'In', r: true, total: true, v: (x) => (x.dir > 0 ? x.amount : 0), f: (x) => (x.dir > 0 ? '<span class="pos">' + inr(x.amount) + '</span>' : '') },
      { k: 'out', l: 'Out', r: true, total: true, v: (x) => (x.dir < 0 ? x.amount : 0), f: (x) => (x.dir < 0 ? '<span class="neg">' + inr(x.amount) + '</span>' : '') },
    ], shown, { actions: (x) => rowActions(x.t, x.rec), name: 'Money in & out', sort: { k: 'date', dir: 'desc' }, empty: 'Nothing in this period' }) + '</div>';
    h += '<p class="small muted">Money received from clients is added on the client’s page; costs on Office expenses, the client page and Employees & salary — they all show here. “Money received” is for owners’ capital, loans, refunds and other income; “Money paid out” for drawings, repaying a director or a loan, and moving money between your own accounts (a transfer is not counted in the totals unless one account is chosen).</p>';
    return h;
  }

  function viewOffice() {
    const st = ui('office');
    const p = periodRange(st);
    // Office things bought by employees with their own money are listed too (paid back with salary).
    const byEmp = officePurchases().map((x) => ({ id: x.id, _emp: true, date: x.date, category: officeCatOf(x), description: x.fromTo || x.notes, paidTo: 'Bought by ' + empName(x.employeeId), mode: officePurchaseStatus(x), amount: x.amount, createdBy: x.createdBy }));
    const inPeriod = rows('OfficeExpenses').concat(byEmp).filter((r) => inRange(r.date, p));
    const filtered = inPeriod.filter((r) => (!st.category || r.category === st.category) && (!st.mode || r.mode === st.mode || (st.mode === '__emp' && r._emp)) &&
      matchQ('office', r.category, r.description, r.paidTo, r.billNo, r.notes));
    const empTotal = sum(inPeriod.filter((r) => r._emp), 'amount');
    const byCat = {};
    inPeriod.forEach((r) => { byCat[r.category] = (byCat[r.category] || 0) + num(r.amount); });

    let h = pageHead('Office expenses', 'Rent, electricity, water, tea / coffee and other office spending', csvBtn('office') + addBtn('OfficeExpenses', 'Add expense'));
    // the same purchase entered twice: as an office expense and as an employee's expense
    const dupOffice = [];
    rows('OfficeExpenses').filter((r) => inRange(r.date, p)).forEach((r) => {
      const t0 = new Date(r.date + 'T00:00:00').getTime();
      const twin = officePurchases().find((x) => Math.abs(num(x.amount) - num(r.amount)) < 0.5 && x.date && Math.abs(new Date(x.date + 'T00:00:00').getTime() - t0) <= 10 * 864e5);
      if (twin) dupOffice.push([r, twin]);
    });
    if (dupOffice.length) {
      h += '<div class="notice" style="margin:0 0 12px"><b>⚠ Counted twice? ' + inr(sum(dupOffice.map((d) => d[0]), 'amount')) + '</b> — these are entered as an office expense and also as bought by an employee. The cost counts once: keep the employee’s entry (so they are repaid) and delete the office expense, or the other way round if the company paid the shop.<ul style="margin:6px 0 0;padding-left:18px">' +
        dupOffice.map((d) => '<li>' + esc(fmtDate(d[0].date)) + ' · ' + inr(d[0].amount) + ' · ' + esc(d[0].description || d[0].category) + ' — and bought by ' + esc(empName(d[1].employeeId)) + ' on ' + esc(fmtDate(d[1].date)) + '</li>').join('') + '</ul></div>';
    }
    h += '<div class="filters">' + periodControls('office') + searchFilter('office', 'Search…') +
      selectFilter('office', 'category', 'All categories', usedOpts(rows('OfficeExpenses'), 'category', ui('office').category)) + selectFilter('office', 'mode', 'All modes', [['__emp', 'Bought by employees']].concat(list('paymentModes').map((m) => [m, m]))) + '</div>';
    h += '<div class="chips"><div class="chip"><span class="k">Total</span><span class="v num">' + inr(sum(inPeriod, 'amount')) + '</span></div>' +
      (empTotal ? '<div class="chip"><span class="k">Bought by employees (repaid with salary)</span><span class="v num">' + inr(empTotal) + '</span></div>' : '') +
      Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]).map((k) => '<div class="chip"><span class="k">' + esc(k) + '</span><span class="v num">' + inr(byCat[k]) + '</span></div>').join('') + '</div>';
    h += '<div class="card">' + dataTable('office', [
      { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
      { k: 'category', l: 'Category', primary: true, f: (r) => '<b>' + esc(r.category) + '</b>' + billLink(r._emp ? byId('EmployeeExpenses', r.id) : r) + (r.description ? '<div class="cell-sub">' + esc(r.description) + '</div>' : '') },
      { k: 'paidTo', l: 'Paid to', f: (r) => (r._emp ? '<span class="badge">' + esc(r.paidTo) + '</span>' : esc(r.paidTo)) + (r.billNo ? '<div class="cell-sub">Bill ' + esc(r.billNo) + '</div>' : '') },
      { k: 'mode', l: 'Mode', f: (r) => esc(r.mode) },
      { k: 'createdBy', l: 'Added by', f: (r) => esc(userName(r.createdBy)) },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], filtered, { actions: (r) => rowActions(r._emp ? 'EmployeeExpenses' : 'OfficeExpenses', r._emp ? byId('EmployeeExpenses', r.id) : r), name: 'Office expenses', sort: { k: 'date', dir: 'desc' }, empty: 'No office expenses in this period' }) + '</div>';
    if (empTotal) h += '<p class="small muted">“Bought by employees” = things an employee paid for with their own money (Employees &amp; salary → Expenses, with an office category). They are paid back with that month’s salary, so on the Dashboard this money counts as office spending, not salary — nothing is counted twice.</p>';
    return h;
  }


  // ---------------------------------------------------------------------------
  // Bank check: read the bank's PDF statement in the browser, match every line
  // with the Day Book, and add the missing ones to the Day Book.
  // ---------------------------------------------------------------------------
  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  let pdfJsReady = null;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    if (!pdfJsReady) {
      pdfJsReady = new Promise((ok, fail) => {
        const sc = document.createElement('script');
        sc.src = PDFJS + 'pdf.min.js';
        sc.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; ok(); };
        sc.onerror = () => { pdfJsReady = null; fail(new Error('Could not load the PDF reader — check the internet and try again')); };
        document.head.appendChild(sc);
      });
    }
    return pdfJsReady;
  }

  async function readStatementPdf(file) {
    await loadPdfJs();
    const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const items = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      tc.items.forEach((it) => { const s = String(it.str || '').trim(); if (s) items.push({ s, x: it.transform[4], y: it.transform[5], w: it.width || 0, p }); });
    }
    return parseStatement(items);
  }

  // Statement table: Date | Value date | Particulars | Tran type (C/D) | Cheque | Withdrawals | Deposits | Balance.
  // Columns come from the heading; every transaction is found by its Balance figure,
  // and the other cells of that row are the items nearest to it.
  function parseStatement(items) {
    const MON = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
    const isNum = (s) => /^-?[\d,]*\.?\d+$/.test(s);
    const toNum = (s) => Number(String(s).replace(/,/g, ''));
    const cx = (it) => it.x + (it.w || 0) / 2;
    const find = (re) => items.find((it) => re.test(it.s));
    const hBal = find(/^Balance$/i), hW = find(/^Withdrawals?$/i), hD = find(/^Deposits?$/i), hPart = find(/^Particulars$/i);
    if (!hBal || !hW || !hD || !hPart) return { lines: [], error: 'Could not find the columns (Particulars, Withdrawals, Deposits, Balance)' };
    const hTran = items.find((it) => /^(Tran|Type)$/i.test(it.s) && it.p === hPart.p) || hPart;
    const hCheque = items.find((it) => /^Cheque$/i.test(it.s) && it.p === hPart.p);
    const hDates = items.filter((it) => it.p === hPart.p && /^(Date|Value)$/i.test(it.s) && Math.abs(it.y - hPart.y) < 12).sort((a, b) => a.x - b.x);
    const dateRight = hDates.length >= 2 ? (cx(hDates[0]) + cx(hDates[1])) / 2 : hPart.x - 40; // date column ends here
    const partLeft = hDates.length >= 2 ? (cx(hDates[hDates.length - 1]) + cx(hPart)) / 2 : dateRight;
    const tranLeft = hCheque && hTran !== hPart ? cx(hTran) - (cx(hCheque) - cx(hTran)) / 2 : (cx(hPart) + cx(hW)) / 2;
    const numCols = [['dr', cx(hW)], ['cr', cx(hD)], ['bal', cx(hBal)]];
    const colOf = (it) => numCols.reduce((best, c) => (Math.abs(cx(it) - c[1]) < Math.abs(cx(it) - best[1]) ? c : best), numCols[0])[0];
    const headY = hPart.y;
    const body = items.filter((it) => !(it.p === hPart.p && it.y >= headY - 8));
    const skipY = body.filter((it) => /GRAND|TOTAL|Abbreviation|^Page \d+ of \d+$/i.test(it.s)).map((it) => [it.p, it.y]);
    const live = body.filter((it) => !skipY.some((sy) => sy[0] === it.p && Math.abs(sy[1] - it.y) < 3));
    const anchors = live.filter((it) => isNum(it.s) && it.x > tranLeft && colOf(it) === 'bal').sort((a, b) => a.p - b.p || b.y - a.y);
    if (!anchors.length) return { lines: [], error: 'No transactions found' };
    const gaps = [];
    for (let k = 1; k < anchors.length; k++) if (anchors[k].p === anchors[k - 1].p) gaps.push(anchors[k - 1].y - anchors[k].y);
    gaps.sort((a, b) => a - b);
    const rowH = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 40;
    const rowsOf = anchors.map(() => []);
    live.forEach((it) => {
      let best = -1, dist = 1e9;
      anchors.forEach((a, k) => { if (a.p === it.p && Math.abs(a.y - it.y) < dist) { dist = Math.abs(a.y - it.y); best = k; } });
      if (best >= 0 && dist <= rowH * 1.2) rowsOf[best].push(it);
    });
    const lines = [];
    anchors.forEach((a, k) => {
      const cell = rowsOf[k].sort((p, q) => q.y - p.y || p.x - q.x);
      // The Date cell can wrap ("04-NOV-" / "2026") and sit next to the Value date ("04-NOV-26"):
      // read it column by column, and prefer a full 4-digit year.
      const dItems = cell.filter((it) => cx(it) < dateRight).sort((p, q) => p.x - q.x || q.y - p.y);
      const texts = dItems.map((it) => {
        let t = it.s.replace(/\s+/g, '');
        if (/-$/.test(t)) { const below = dItems.find((o) => o !== it && Math.abs(o.x - it.x) < 30 && o.y < it.y && /^\d{2,4}$/.test(o.s.trim())); if (below) t += below.s.trim(); }
        return t;
      });
      const dm = texts.reduce((m, t) => m || t.match(/^(\d{1,2})-?([A-Za-z]{3})-?(\d{4})$/), null) ||
        texts.reduce((m, t) => m || t.match(/^(\d{1,2})-?([A-Za-z]{3})-?(\d{2})$/), null) ||
        cell.filter((it) => cx(it) < dateRight).map((it) => it.s).join('').replace(/\s+/g, '').match(/(\d{1,2})-?([A-Za-z]{3})-?(\d{4}|\d{2})/);
      if (!dm || !MON[dm[2].toUpperCase()]) return;
      const yr = dm[3].length === 2 ? '20' + dm[3] : dm[3];
      const date = yr + '-' + String(MON[dm[2].toUpperCase()]).padStart(2, '0') + '-' + dm[1].padStart(2, '0');
      const type = cell.find((it) => /^[CD]$/.test(it.s) && it.x >= tranLeft - 2);
      let dr = 0, cr = 0;
      cell.filter((it) => isNum(it.s) && it.x > tranLeft && it !== a).forEach((it) => { const c = colOf(it); if (c === 'dr') dr = toNum(it.s); if (c === 'cr') cr = toNum(it.s); });
      if (!dr && !cr) return;
      const vdPiece = (t) => /^\d{1,2}-$|^[A-Za-z]{3}-\d{2}$|^\d{1,2}-[A-Za-z]{3}-?(\d{2})?$|^\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$|^[AP]M$/i.test(t);
      const text = cell.filter((it) => cx(it) >= dateRight && it.x < tranLeft - 2 && it !== type && !(cx(it) < partLeft && vdPiece(it.s))).map((it) => it.s).join(' ').replace(/\s+/g, ' ').trim();
      lines.push({ date, text, dr, cr, type: type ? type.s : '', balance: toNum(a.s) });
    });
    let chainBad = 0;
    for (let i = 1; i < lines.length; i++) {
      const p = lines[i - 1], b = lines[i];
      if (Math.abs(p.balance + b.cr - b.dr - b.balance) > 0.02) chainBad++;
    }
    let grandW = null, grandD = null;
    const g = items.find((it) => /GRAND/i.test(it.s));
    if (g) {
      items.filter((it) => it.p === g.p && Math.abs(it.y - g.y) < 4 && isNum(it.s)).forEach((it) => { const c = colOf(it); if (c === 'dr') grandW = toNum(it.s); if (c === 'cr') grandD = toNum(it.s); });
    }
    return { lines: lines.map((l) => ({ date: l.date, text: l.text, dr: l.dr, cr: l.cr, balance: l.balance })), chainBad, grandW, grandD };
  }

  const BANK_KIND = { payment: 'Client payment', site: 'Site cost', office: 'Office expense', salary: 'Salary', advance: 'Advance', ignore: 'Not counted', expense: 'Employee expense', exppay: 'Paid expense (conveyance)' };

  async function bankRunCheck() {
    const b = S.bank;
    const r = await api('bankCheck', { lines: b.lines.map((l) => ({ date: l.date, dr: l.dr, cr: l.cr, text: l.text, remark: l.remark || '' })) });
    r.lines.forEach((x, i) => {
      const l = b.lines[i];
      l.found = x.found; l.goesTo = x.goesTo; l.narration = x.narration;
      if (!l.remarkTouched) l.remark = x.remark || '';
      if (l.add === undefined) l.add = !x.found;
      l.addTouched = l.addTouched || false;
      if (x.found) l.add = false;
    });
    smartSalaryRemarks(b.lines);
    // clear lines are ticked; a line the dashboard is not sure about gets ❓ and waits for a remark
    b.lines.forEach((l) => {
      if (l.found || l.failed) { l.doubt = ''; return; }
      l.doubt = l.remarkTouched ? '' : bankDoubt(l);
      if (!l.addTouched) l.add = !l.doubt;
    });
    b.checkedAt = Date.now();
  }
  // Why a missing bank line needs a person to look at it ('' = clear enough to add as it is).
  function bankDoubt(l) {
    const g = l.goesTo;
    if (!g) return 'Not sorted — type who / what it is';
    if (g.kind === 'ignore' && /no matching client rule|from an employee/i.test(g.target || '')) return 'Money in — from which client / person?';
    if (g.kind === 'site' && /unassigned/i.test(g.target || '')) return 'Site payment — which site?';
    if (g.kind === 'office' && /general office/i.test(g.target || '') && !l.remark) return 'Office expense — what for?';
    if ((g.kind === 'salary' || g.kind === 'advance') && /\(₹[\d,]+ was due\)/.test(g.target || '') && l.dr > num((g.target.match(/₹([\d,]+) was due/) || [])[1].replace(/,/g, '')) * 1.5) return 'More than the salary still due — salary or advance?';
    if (!l.remark && /\b\d{10}\b/.test(l.narration || '') && !/charges|bank/i.test(g.target || '')) return 'Payee known only by a phone number — who is it?';
    return '';
  }

  // A payment to an employee: last month's salary while that salary is still due, otherwise an advance
  // on this month (conveyance / expense payments are left as they are). The remark tells the Day Book sync.
  function smartSalaryRemarks(lines) {
    const due = {};
    lines.filter((l) => !l.found && !l.remarkTouched && l.dr && l.goesTo && ['salary', 'advance'].includes(l.goesTo.kind))
      .sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0)).forEach((l) => {
        if (/convey|convay|conve\b|exp\b|expense|travel|petrol|fuel/i.test(l.text + ' ' + (l.remark || ''))) return;
        const emp = rows('Employees').find((e) => e.name && e.name.toLowerCase() === String(l.goesTo.target || '').toLowerCase());
        if (!emp) return;
        // same rule as the Day Book sync: salary is paid the month after (October's in November)
        const prev = addMonths(l.date.slice(0, 7), -1);
        const k = emp.id + '|' + prev;
        if (!(k in due)) due[k] = Math.max(0, salaryFor(emp, prev).balance);
        if (due[k] > 0.5) {
          l.remark = emp.name + ' Salary for ' + fmtMonth(prev);
          l.goesTo = { kind: 'salary', target: emp.name + ' · ' + fmtMonth(prev) + ' salary (' + inr(due[k]) + ' was due)' };
          due[k] = round2(due[k] - l.dr);
        } else {
          l.remark = emp.name + ' Advance';
          l.goesTo = { kind: 'advance', target: emp.name + ' · advance on ' + fmtMonth(cycleOf(l.date)) + ' salary' };
        }
      });
  }

  function viewBank() {
    if (!canWrite()) return '<div class="empty">Only Admin and Accountant can use the bank check.</div>';
    const b = S.bank;
    let h = pageHead('Bank check', 'Upload the bank statement — every line is matched with the Day Book, and the missing ones can be added in one click', '');
    h += '<div class="card" style="margin-bottom:16px"><div class="card-body" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
      '<label class="btn primary" style="cursor:pointer">' + icon('plus') + (b ? 'Upload another statement' : 'Upload bank statement (PDF)') + '<input type="file" id="bank-file" accept="application/pdf,.pdf" multiple hidden></label>' +
      '<span class="small muted">Choose one or many PDFs at once (e.g. April to December). They are read in your browser; nothing is saved until you press “Add to the Day Book”.</span></div></div>';
    if (!b) return h + '<div class="empty">No statement loaded yet.</div>';
    if (b.loading) return h + '<div class="empty">' + esc(b.loading) + '</div>';
    const ls = b.lines;
    const W = round2(sum(ls, 'dr')), D = round2(sum(ls, 'cr'));
    const okTotals = (b.files || []).every((f) => f.ok);
    const failedN = ls.filter((l) => l.failed).length;
    const miss = ls.filter((l) => !l.found && !l.failed), found = ls.filter((l) => l.found);
    if ((b.files || []).length > 1) {
      h += '<div class="small muted" style="margin:0 0 10px">' + b.files.map((f) => (f.ok ? '✓ ' : '⚠ ') + esc(fmtDate(f.from)) + ' – ' + esc(fmtDate(f.to)) + ' (' + f.n + ')').join(' · ') + ' — lines that two statements share are counted once.</div>';
    }
    h += '<div class="kpis">' +
      kpi('Bank lines', String(ls.length), esc(b.name) + (ls.length ? ' · ' + fmtDate(ls[0].date) + ' – ' + fmtDate(ls[ls.length - 1].date) : '')) +
      kpi('Money out', inr(W), okTotals ? '✓ matches the statement total' + ((b.files || []).length > 1 ? 's' : '') : '⚠ a statement total does not match', okTotals ? '' : 'bad') +
      kpi('Money in', inr(D), okTotals ? '✓ matches the statement total' + ((b.files || []).length > 1 ? 's' : '') : '⚠ a statement total does not match', okTotals ? 'good' : 'bad') +
      kpi('Already in the Day Book', String(found.length), b.checkedAt ? 'same amount, within 4 days' : 'checking…', 'good') +
      kpi('Missing from the Day Book', String(miss.length), inr(sum(miss, 'dr')) + ' out · ' + inr(sum(miss, 'cr')) + ' in', miss.length ? 'bad' : 'good') +
      (failedN ? kpi('Failed UPI (left out)', String(failedN / 2), 'paid and returned the same day') : '') + '</div>';
    if (b.chainBad) h += '<div class="notice" style="margin-bottom:12px">⚠ ' + b.chainBad + ' line(s) could not be read cleanly (balance does not follow). Check them in the PDF.</div>';
    if (miss.length) {
      const sel = miss.filter((l) => l.add).length;
      const doubtN = miss.filter((l) => l.doubt).length;
      h += '<div class="notice" style="margin:0 0 12px">✅ <b>' + (miss.length - doubtN) + ' clear</b> — ticked, ready to add. ❓ <b>' + doubtN + ' need a look</b> — not ticked: type who / which site in Remark and press “Check again” (or tick it if it is fine as it is).</div>';
      h += '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>Not in the Day Book (' + miss.length + ')</h2><div class="sp">' +
        '<button class="btn sm" data-act="bank-recheck">' + icon('refresh') + 'Check again</button>' +
        '<button class="btn sm primary" data-act="bank-add"' + (sel ? '' : ' disabled') + '>' + icon('plus') + 'Add ' + sel + ' to the Day Book</button></div></div>' +
        '<p class="small muted" style="margin:0 14px 8px">Type who / which site in “Remark” (e.g. <i>Mridul Sharma ( Dwarka Site )</i>, <i>Saban Jha Salary</i>, <i>Office Rent</i>) — the sorting rules use it, and the dashboard remembers it for this UPI id / name next time. Press “Check again” to see where it will go.</p>' +
        dataTable('bank-miss', [
          { k: 'add', l: '', f: (l) => '<input type="checkbox" data-bank-add="' + ls.indexOf(l) + '"' + (l.add ? ' checked' : '') + ' aria-label="Add">' },
          { k: 'sure', l: '', v: (l) => (l.doubt ? 0 : 1), f: (l) => (l.doubt ? '<span title="' + esc(l.doubt) + '" style="font-size:18px">❓</span>' : '<span title="Clear">✅</span>'), csv: (l) => (l.doubt ? 'CHECK: ' + l.doubt : 'clear') },
          { k: 'date', l: 'Date', f: (l) => esc(fmtDate(l.date)), csv: (l) => l.date },
          { k: 'text', l: 'Bank narration', primary: true, f: (l) => '<b>' + esc(l.narration || l.text) + '</b><div class="cell-sub">' + esc(l.text) + '</div>' },
          { k: 'remark', l: 'Remark (who / which site)', v: (l) => l.remark, f: (l) => '<input class="input" style="min-width:200px" list="bank-targets" data-bank-remark="' + ls.indexOf(l) + '" value="' + esc(l.remark || '') + '">' },
          { k: 'goes', l: 'Goes to', v: (l) => (l.goesTo ? l.goesTo.kind : ''), f: (l) => (l.goesTo ? '<span class="badge' + (l.goesTo.kind === 'ignore' ? '' : l.goesTo.target === 'Unassigned site work' ? ' bad' : ' good') + '">' + esc(BANK_KIND[l.goesTo.kind] || l.goesTo.kind) + '</span><div class="cell-sub">' + esc(l.goesTo.target) + '</div>' : '') + (l.doubt ? '<div class="cell-sub" style="color:var(--bad)">❓ ' + esc(l.doubt) + '</div>' : '') },
          { k: 'out', l: 'Out', r: true, total: true, v: (l) => l.dr, f: (l) => (l.dr ? '<span class="neg">' + inr(l.dr) + '</span>' : '') },
          { k: 'in', l: 'In', r: true, total: true, v: (l) => l.cr, f: (l) => (l.cr ? '<span class="pos">' + inr(l.cr) + '</span>' : '') },
        ], miss, { name: 'Bank lines not in the Day Book', sort: { k: 'date', dir: 'asc' }, pageSize: 50 }) + '</div>';
      h += '<datalist id="bank-targets">' + rows('Clients').map((c) => '<option value="' + esc(c.name) + '">').join('') + rows('Employees').map((e) => '<option value="' + esc(e.name + ' Salary') + '"><option value="' + esc(e.name + ' Advance') + '">').join('') + list('officeCategories').map((c) => '<option value="' + esc(c) + '">').join('') + '</datalist>';
    } else h += '<div class="notice" style="margin-bottom:16px">✓ Every bank line is in the Day Book.</div>';
    const wrong = found.filter((l) => l.found && l.found.mismatch);
    if (wrong.length) {
      h += '<div class="card" style="margin-bottom:16px;border-color:var(--bad)"><div class="card-head"><h2>⚠ In the Day Book, but to someone else? (' + wrong.length + ')</h2></div><div class="card-body">' +
        '<p class="small muted" style="margin-top:0">Same date and amount, but the Day Book names a different person than the bank. Correct the Day Book row (Sheet data → Day Book, edit the row) — the dashboard then counts it right.</p><ul style="margin:0;padding-left:18px">' +
        wrong.map((l) => '<li style="margin-bottom:6px"><b>' + esc(fmtDate(l.date)) + ' · ' + inr(l.dr || l.cr) + '</b> — ' + esc(l.found.mismatch) + '<div class="cell-sub">Day Book row ' + esc(l.found.row) + ': ' + esc([l.found.narration, l.found.remarks].filter(Boolean).join(' | ')) + ' · Bank: ' + esc(l.text) + '</div></li>').join('') + '</ul></div></div>';
    }
    if (found.length) {
      h += '<details class="card"><summary class="card-head" style="cursor:pointer"><h2>Already in the Day Book (' + found.length + ')</h2></summary>' + dataTable('bank-found', [
        { k: 'date', l: 'Bank date', f: (l) => esc(fmtDate(l.date)), csv: (l) => l.date },
        { k: 'text', l: 'Bank narration', primary: true, f: (l) => esc(l.text) },
        { k: 'db', l: 'Day Book line', f: (l) => esc(fmtDate(l.found.date)) + ' · ' + esc(l.found.narration) + '<div class="cell-sub">' + esc(l.found.remarks) + ' · row ' + esc(l.found.row) + '</div>' },
        { k: 'amt', l: 'Amount', r: true, v: (l) => l.dr || l.cr, f: (l) => (l.dr ? '<span class="neg">−' + inr(l.dr) + '</span>' : '<span class="pos">+' + inr(l.cr) + '</span>') },
      ], found, { name: 'Bank lines in the Day Book', sort: { k: 'date', dir: 'asc' }, pageSize: 50 }) + '</details>';
    }
    return h;
  }

  // ---------------------------------------------------------------------------
  // Missed entries: bank lines missing from the Day Book, split by the accountant
  // who was on duty that day. Periods are kept in this browser only.
  // ---------------------------------------------------------------------------
  const MISSED_KEY = 'ul.missedPeriods';
  const MISSED_DEFAULT = [{ name: 'Lata', from: '2026-04-01', to: '2026-09-22' }, { name: 'Prem', from: '2026-09-27', to: '2026-11-09' }];
  function missedPeriods() {
    try { const p = JSON.parse(localStorage.getItem(MISSED_KEY)); if (Array.isArray(p) && p.length) return p; } catch (e) { /* default */ }
    return MISSED_DEFAULT;
  }
  function missedWho(date) {
    const p = missedPeriods().find((x) => x.name && date >= x.from && date <= x.to);
    return p ? p.name : 'No accountant';
  }
  // A failed UPI: the bank takes the money and gives it back the same day (UPIFED reversal). Both lines are left out.
  function failedUpi(ls) {
    const out = new Set();
    ls.forEach((c, i) => {
      if (!c.cr || !/UPIFED/i.test(c.text)) return;
      const ref = (c.text.match(/\d{10,}/) || [])[0];
      const cand = ls.map((d, j) => j).filter((j) => !out.has(j) && ls[j].dr && Math.abs(ls[j].dr - c.cr) < 0.01 && ls[j].date === c.date && j !== i);
      const j = cand.find((k) => ref && ls[k].text.includes(ref)) ?? cand[0];
      if (j !== undefined) { out.add(i); out.add(j); }
    });
    return out;
  }

  function viewMissed() {
    if (!canWrite()) return '<div class="empty">Only Admin and Accountant can use this page.</div>';
    const b = S.bank;
    let h = pageHead('Missed entries', 'Bank lines missing from the Day Book, by the accountant on duty that day', '');
    h += '<div class="card" style="margin-bottom:16px"><div class="card-body" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
      '<label class="btn primary" style="cursor:pointer">' + icon('plus') + (b ? 'Upload another statement' : 'Upload bank statement (PDF)') + '<input type="file" id="bank-file" accept="application/pdf,.pdf" multiple hidden></label>' +
      missedPeriods().map((p, i) => '<span class="small" style="display:flex;gap:6px;align-items:center">' + '<input class="input" style="width:90px" data-missed-p="' + i + '|name" value="' + esc(p.name) + '"> ' +
        '<input class="input" style="width:150px" type="date" data-missed-p="' + i + '|from" value="' + esc(p.from) + '"> – <input class="input" style="width:150px" type="date" data-missed-p="' + i + '|to" value="' + esc(p.to) + '"></span>').join('') +
      '</div></div>';
    if (!b) return h + '<div class="empty">No statement loaded yet.</div>';
    if (b.loading) return h + '<div class="empty">' + esc(b.loading) + '</div>';
    const ls = b.lines;
    const failed = failedUpi(ls);
    failed.forEach((i) => { ls[i].add = false; });
    const miss = ls.filter((l, i) => !l.found && !failed.has(i));
    const names = missedPeriods().map((p) => p.name).concat('No accountant');
    h += '<div class="kpis">' + names.map((n) => {
      const m = miss.filter((l) => missedWho(l.date) === n);
      return kpi(esc(n) + ' missed', String(m.length), inr(sum(m, 'dr')) + ' out · ' + inr(sum(m, 'cr')) + ' in', m.length && n !== 'No accountant' ? 'bad' : '');
    }).join('') + kpi('Failed UPI (left out)', String(failed.size / 2), 'paid and returned the same day') + '</div>';
    const sel = miss.filter((l) => l.add).length;
    h += '<div style="display:flex;gap:8px;margin-bottom:12px"><button class="btn sm" data-act="bank-recheck">' + icon('refresh') + 'Check again</button>' +
      '<button class="btn sm primary" data-act="bank-add"' + (sel ? '' : ' disabled') + '>' + icon('plus') + 'Add ' + sel + ' to the Day Book</button></div>';
    names.forEach((n) => {
      const m = miss.filter((l) => missedWho(l.date) === n);
      if (!m.length) return;
      h += '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>' + esc(n) + ' missed (' + m.length + ')</h2></div>' +
        dataTable('missed-' + n.replace(/\W/g, ''), [
          { k: 'add', l: '', f: (l) => '<input type="checkbox" data-bank-add="' + ls.indexOf(l) + '"' + (l.add ? ' checked' : '') + ' aria-label="Add">' },
          { k: 'mark', l: '', f: (l) => (l.doubt ? '<span title="' + esc(l.doubt) + '">❓</span>' : '🔴') },
          { k: 'date', l: 'Date', f: (l) => esc(fmtDate(l.date)), csv: (l) => l.date },
          { k: 'text', l: 'Bank narration', primary: true, f: (l) => '<b>' + esc(l.narration || l.text) + '</b><div class="cell-sub">' + esc(l.text) + '</div>' },
          { k: 'remark', l: 'Remark (who / which site)', v: (l) => l.remark, f: (l) => '<input class="input" style="min-width:200px" list="bank-targets" data-bank-remark="' + ls.indexOf(l) + '" value="' + esc(l.remark || '') + '">' },
          { k: 'out', l: 'Out', r: true, total: true, v: (l) => l.dr, f: (l) => (l.dr ? '<span class="neg">' + inr(l.dr) + '</span>' : '') },
          { k: 'in', l: 'In', r: true, total: true, v: (l) => l.cr, f: (l) => (l.cr ? '<span class="pos">' + inr(l.cr) + '</span>' : '') },
        ], m, { name: n + ' missed entries', sort: { k: 'date', dir: 'asc' }, pageSize: 50 }) + '</div>';
    });
    if (!miss.length) h += '<div class="notice">✓ Nothing missed in this statement.</div>';
    h += '<datalist id="bank-targets">' + rows('Clients').map((c) => '<option value="' + esc(c.name) + '">').join('') + rows('Employees').map((e) => '<option value="' + esc(e.name + ' Salary') + '"><option value="' + esc(e.name + ' Advance') + '">').join('') + list('officeCategories').map((c) => '<option value="' + esc(c) + '">').join('') + '</datalist>';
    return h;
  }

  // One or many statements (e.g. April to December): read each, check each against its own totals,
  // join them without the lines that two statements share, and leave out failed UPIs (paid and returned).
  async function bankLoadFile(files) {
    files = Array.from(files && files.length !== undefined ? files : [files]).filter(Boolean);
    if (!files.length) return;
    S.bank = { name: files.length > 1 ? files.length + ' statements' : files[0].name, lines: [], loading: 'Reading ' + files.length + ' statement' + (files.length > 1 ? 's' : '') + '…' };
    renderPage();
    try {
      const seen = new Set(), lines = [], info = [];
      let chainBad = 0;
      for (const f of files) {
        S.bank.loading = 'Reading ' + f.name + '…'; renderPage();
        const st = await readStatementPdf(f);
        if (!st.lines.length) throw new Error(f.name + ': ' + (st.error ? st.error + '. ' : '') + 'Is this the bank statement (with Date, Particulars, Withdrawals, Deposits, Balance)?');
        const W = round2(sum(st.lines, 'dr')), Dp = round2(sum(st.lines, 'cr'));
        info.push({ name: f.name, from: st.lines[0].date, to: st.lines[st.lines.length - 1].date, n: st.lines.length, ok: st.grandW === null || (Math.abs(st.grandW - W) < 0.02 && Math.abs(st.grandD - Dp) < 0.02) });
        chainBad += st.chainBad || 0;
        st.lines.forEach((l) => { const k = [l.date, l.dr, l.cr, l.text.replace(/\s+/g, '')].join('|'); if (!seen.has(k)) { seen.add(k); lines.push(l); } });
      }
      lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      const one = files.length === 1;
      S.bank = { name: one ? files[0].name : files.length + ' statements', files: info, lines: lines, grandW: one ? null : null, grandD: null, chainBad: chainBad, loading: 'Matching ' + lines.length + ' lines with the Day Book…' };
      if (one) { const st0 = info[0]; S.bank.allOk = st0.ok; }
      renderPage();
      await bankRunCheck();
      failedUpi(S.bank.lines).forEach((i) => { S.bank.lines[i].failed = true; S.bank.lines[i].add = false; });
      S.bank.loading = '';
    } catch (e) { toast(e.message, true); S.bank = null; }
    renderPage();
  }


  // ---------------------------------------------------------------------------
  // Employees & salary
  // ---------------------------------------------------------------------------
  function viewSalary() {
    const st = ui('salary');
    if (!st.month) st.month = lastMonth(); // salary being paid now is for last month's work
    const emps = rows('Employees');
    let h = pageHead('Employees & salary', 'Salary month runs ' + (cycleDay() > 1 ? cycleDay() + 'th to ' + (cycleDay() - 1) + 'th — e.g. October = ' + cycleLabel('2026-10').replace(/ 2026/g, '') : '1st to month end') + '. Expenses, advances and leaves in those dates count in that salary.',
      addBtn('Employees', 'Add employee') + (canWrite() ? '<button class="btn" data-act="add" data-t="SalaryAdvances">' + icon('plus') + 'Give advance</button>' : ''));
    h += tabs('salary', [['sheet', 'Salary sheet'], ['employees', 'Employees', emps.length], ['expenses', 'Expenses', rows('EmployeeExpenses').filter((x) => x.salaryMonth === st.month).length], ['advances', 'Advances', rows('SalaryAdvances').filter((x) => st.scope === 'all' || x.salaryMonth === st.month).length], ['history', 'Payment history', rows('SalaryPayments').filter((x) => st.scope === 'all' || x.salaryMonth === st.month).length]], 'sheet');

    if (st.tab === 'sheet') {
      const sal = salaryEmployees(st.month).map((e) => Object.assign({ id: e.id }, salaryFor(e, st.month)));
      h += '<div class="filters"><input class="input" type="month" data-filter="month" value="' + esc(st.month) + '" aria-label="Salary month">' + rangeTag(st.month) + csvBtn('salary-sheet') + '</div>';
      h += '<div class="kpis">' +
        kpi('Total payable', inr(sum(sal, 'net')), sal.length + ' employees') +
        kpi('Paid', inr(sum(sal, 'paid')), sal.filter((s) => s.pay).length + ' paid', 'good') +
        kpi('Pending', inr(sum(sal.filter((s) => s.balance > 0), 'balance')), sal.filter((s) => s.balance > 0).length + ' employees', 'bad') +
        kpi('Expenses added', inr(sum(sal, 'expenses'))) + kpi('Advances deducted', inr(sum(sal, 'advances'))) + '</div>';
      h += '<div class="card">' + dataTable('salary-sheet', [
        { k: 'name', l: 'Employee', primary: true, v: (s) => s.emp.name, f: (s) => '<a href="#/employees/' + encodeURIComponent(s.emp.id) + '"><b>' + esc(s.emp.name) + '</b></a><div class="cell-sub">' + esc(s.emp.designation || '') + '</div>' },
        { k: 'base', l: 'Base', r: true, total: true, v: (s) => s.base, f: (s) => inr(s.base) },
        { k: 'expenses', l: '+ Expenses', r: true, total: true, v: (s) => s.expenses, f: (s) => (s.expenses ? '<span class="pos">' + inr(s.expenses) + '</span>' : '') + (s.carryOut ? '<div class="cell-sub">' + inr(s.carryOut) + ' → ' + esc(fmtMonth(s.carryTo)) + '</div>' : '') },
        { k: 'carry', l: 'Expenses due before', r: true, total: true, v: (s) => s.carryIn || 0, f: (s) => (s.carryIn > 0.5 ? '<span class="pos">' + inr(s.carryIn) + '</span><div class="cell-sub">till ' + esc(fmtMonth(s.carryFrom)) + '</div>' : s.carryIn < -0.5 ? '<span class="neg">− ' + inr(-s.carryIn) + '</span><div class="cell-sub">paid ahead</div>' : '') },
        { k: 'exppaid', l: '− Paid expense', r: true, total: true, v: (s) => s.expPaid || 0, f: (s) => (s.expPaid ? '<span class="neg">' + inr(s.expPaid) + '</span>' : '') },
        { k: 'advances', l: '− Advances', r: true, total: true, v: (s) => s.advances, f: (s) => s.advances ? '<span class="neg">' + inr(s.advances) + '</span>' : '' },
        { k: 'leave', l: 'Leave days', r: true, total: true, plain: true, v: (s) => s.absentDays, f: (s) => s.absentDays ? esc(s.absentDays) : '' },
        { k: 'adj', l: '± Leave / other', r: true, v: (s) => s.bonus - s.deduction, f: (s) => s.bonus - s.deduction ? inr(s.bonus - s.deduction) : '' },
        { k: 'net', l: 'Net payable', r: true, total: true, v: (s) => s.net, f: (s) => '<b>' + inr(s.net) + '</b>' },
        { k: 'paid', l: 'Paid', r: true, total: true, v: (s) => s.paid, f: (s) => s.pay ? inr(s.paid) + '<div class="cell-sub">' + esc(fmtDate(s.pay.paidDate)) + '</div>' : '' },
        { k: 'status', l: 'Status', v: (s) => slipStatus(s), f: (s) => statusBadge(slipStatus(s)) + (s.pay && Math.abs(s.balance) > 0.009 ? '<div class="cell-sub">' + (s.balance < 0 ? 'Extra paid ' + inr(-s.balance) : 'Bal ' + inr(s.balance)) + '</div>' : '') },
      ], sal, {
        name: 'Salary ' + st.month,
        sort: { k: 'name', dir: 'asc' },
        empty: emps.length ? 'No active employees for this month' : 'Add employees to see the salary sheet',
        actions: (s) => '<button class="btn sm' + (s.pay ? '' : ' primary') + '" data-act="pay" data-id="' + esc(s.emp.id) + '" data-month="' + st.month + '">' + icon('pay') + (s.pay ? 'Edit' : 'Pay') + '</button>',
      }) + '</div>';
    } else if (st.tab === 'employees') {
      const list_ = emps.filter((e) => (!st.status || e.status === st.status) && matchQ('salary', e.name, e.empCode, e.designation, e.phone));
      const src = S.settings.employeeSource;
      h += '<div class="card" style="margin-bottom:12px"><div class="card-body" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">' +
        (src && src.tab
          ? '<div>' + icon('sheet') + ' Linked to sheet tab <a href="#/sheet" data-act="open-sheet-tab" data-id="' + esc(src.tab) + '"><b>' + esc(src.tab) + '</b></a>' +
            '<div class="small muted">' + (src.lastSync ? 'Last synced ' + esc(fmtStamp(src.lastSync)) + ' by ' + esc(userName(src.lastSyncBy)) : 'Not synced yet') + ' · new rows in the sheet become employees</div></div>' +
            (canWrite() ? '<div class="page-actions"><button class="btn" data-act="emp-link">Change link</button><button class="btn primary" data-act="emp-sync">' + icon('refresh') + 'Sync now</button></div>' : '')
          : '<div><b>Keep employees in a Google Sheet tab?</b><div class="small muted">Link a tab (e.g. your staff list) and its rows become employees here, kept in sync.</div></div>' +
            (canWrite() ? '<button class="btn" data-act="emp-link">' + icon('sheet') + 'Link sheet tab</button>' : '')) +
        '</div></div>';
      h += '<div class="filters">' + searchFilter('salary', 'Search employees…') + selectFilter('salary', 'status', 'All', ['Active', 'Inactive']) + csvBtn('employees') + '</div>';
      h += '<div class="card">' + dataTable('employees', [
        { k: 'name', l: 'Employee', primary: true, f: (e) => '<b>' + esc(e.name) + '</b><div class="cell-sub">' + esc([e.empCode, e.designation].filter(Boolean).join(' · ')) + '</div>' },
        { k: 'phone', l: 'Mobile', f: (e) => esc(e.phone) },
        { k: 'joiningDate', l: 'Joined', f: (e) => esc(fmtDate(e.joiningDate)), csv: (e) => e.joiningDate },
        { k: 'perKmRate', l: 'Per km', r: true, v: (e) => num(e.perKmRate) || num(S.settings.company.perKmRate), f: (e) => inr(num(e.perKmRate) || num(S.settings.company.perKmRate)) },
        { k: 'monthlySalary', l: 'Monthly salary', r: true, total: true, v: (e) => hasLeft(e) ? 0 : salaryAt(e, cycleOf(today())), f: (e) => hasLeft(e) ? '<span class="muted">' + inr(salaryAt(e, cycleOf(today()))) + '</span>' : inr(salaryAt(e, cycleOf(today()))) },
        { k: 'status', l: 'Status', f: (e) => e.leavingDate && e.leavingDate < today() ? '<span class="badge">Left ' + esc(fmtDate(e.leavingDate)) + '</span>' : statusBadge(e.status), csv: (e) => e.leavingDate && e.leavingDate < today() ? 'Left ' + e.leavingDate : e.status },
      ], list_, { onRow: 'open-emp', actions: (e) => rowActions('Employees', e), name: 'Employees', sort: { k: 'name', dir: 'asc' }, last: hasLeft, empty: 'No employees yet' }) + '</div>';
    } else if (st.tab === 'expenses') {
      const rate = num(S.settings.company.perKmRate) || 3;
      const monthExp = rows('EmployeeExpenses').filter((x) => x.salaryMonth === st.month);
      const list_ = monthExp.filter((x) => (!st.emp || x.employeeId === st.emp) && matchQ('salary', empName(x.employeeId), x.expenseType, x.fromTo, x.notes));
      const per = {};
      monthExp.forEach((x) => {
        const o = per[x.employeeId] = per[x.employeeId] || { id: x.employeeId, km: 0, conv: 0, other: 0, n: 0, tabs: {} };
        if (num(x.km) || /auto|cab/i.test(x.expenseType || '')) { o.km += num(x.km); o.conv += num(x.amount); } else if (officeCatOf(x)) o.office = (o.office || 0) + num(x.amount); else o.other += num(x.amount);
        o.n++;
        const tab = (String(x.notes || '').match(/From the "([^"]+)" tab/) || [])[1];
        if (tab) o.tabs[tab] = true;
      });
      const monthPaid = rows('ExpensePayments').filter((x) => x.salaryMonth === st.month);
      monthPaid.forEach((x) => { per[x.employeeId] = per[x.employeeId] || { id: x.employeeId, km: 0, conv: 0, other: 0, n: 0, tabs: {} }; });
      const sumRows = Object.values(per).map((o) => {
        const emp = byId('Employees', o.id);
        const sl = emp ? salaryFor(emp, st.month) : null;
        return Object.assign(o, { office: o.office || 0, name: empName(o.id), total: o.conv + o.other + (o.office || 0), paid: sum(monthPaid.filter((x) => x.employeeId === o.id), 'amount'), due: sl ? round2(sl.expDue - sl.paidToExp) : 0 });
      });
      h += '<div class="filters"><input class="input" type="month" data-filter="month" value="' + esc(st.month) + '" aria-label="Salary month">' + rangeTag(st.month) + searchFilter('salary', 'Search expenses…') +
        selectFilter('salary', 'emp', 'All employees', emps.map((e) => [e.id, e.name])) + addBtn('EmployeeExpenses', 'Add expense', { salaryMonth: st.month }) + addBtn('ExpensePayments', 'Paid expense', { salaryMonth: st.month }) + csvBtn('sal-exp') + '</div>';
      h += '<div class="kpis">' + kpi('Total expenses', inr(sum(monthExp, 'amount')), fmtMonth(st.month)) +
        kpi('Conveyance (bike + auto/cab)', inr(sumRows.reduce((a, o) => a + o.conv, 0)), sumRows.reduce((a, o) => a + o.km, 0).toLocaleString('en-IN') + ' km by bike × ' + inr(rate)) +
        kpi('Other expenses', inr(sumRows.reduce((a, o) => a + o.other, 0)), 'Food, cab, material…') +
        kpi('Paid expense (conveyance)', inr(sum(monthPaid, 'amount')), plural(monthPaid.length, 'payment'), 'good') +
        kpi('Employees', String(sumRows.length), 'with expenses this month') + '</div>';
      const allDups = expenseDups(st.emp || '');
      if (allDups.length) h += dupNotice(allDups, true);
      h += '<p class="small muted" style="margin:0 0 10px">Expenses are a running account per employee: expenses add up, and conveyance / expense money paid to the employee (“Paid expense”, or a conveyance payment in the Day Book / bank) is taken off — what is left is paid later. Lines written in each employee’s own tab of the Google Sheet (e.g. “Divya Singh”, “Archit Conve Sheet”) come here automatically: Date · Particulars · Dr amount, or Date · KM · Rate for conveyance. Advances and salary in those tabs are skipped — they come from the Day Book.</p>';
      h += '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>Per employee · ' + esc(fmtMonth(st.month)) + '</h2></div>' + dataTable('sal-exp-sum', [
        { k: 'name', l: 'Employee', primary: true, f: (o) => '<a href="#/employees/' + encodeURIComponent(o.id) + '"><b>' + esc(o.name) + '</b></a><div class="cell-sub">' + esc(Object.keys(o.tabs).map((t) => 'Sheet: ' + t).join(', ')) + '</div>' },
        { k: 'km', l: 'KM', r: true, total: true, plain: true, v: (o) => o.km, f: (o) => o.km ? o.km.toLocaleString('en-IN') : '' },
        { k: 'conv', l: 'Conveyance', r: true, total: true, v: (o) => o.conv, f: (o) => o.conv ? inr(o.conv) : '' },
        { k: 'office', l: 'Bought for office', r: true, total: true, v: (o) => o.office, f: (o) => o.office ? inr(o.office) : '' },
        { k: 'other', l: 'Other expenses', r: true, total: true, v: (o) => o.other, f: (o) => o.other ? inr(o.other) : '' },
        { k: 'total', l: 'Expenses this month', r: true, total: true, v: (o) => o.total, f: (o) => '<b>' + inr(o.total) + '</b>' },
        { k: 'paid', l: '− Paid (conveyance)', r: true, total: true, v: (o) => o.paid, f: (o) => o.paid ? '<span class="neg">' + inr(o.paid) + '</span>' : '' },
        { k: 'due', l: 'Still due (all months)', r: true, total: true, v: (o) => o.due, f: (o) => (o.due < -0.5 ? '<span class="pos">' + inr(-o.due) + ' paid ahead</span>' : '<b>' + inr(o.due) + '</b>') },
      ], sumRows, { name: 'Expenses per employee', sort: { k: 'total', dir: 'desc' }, empty: 'No expenses for this month' }) + '</div>';
      h += '<div class="card">' + dataTable('sal-exp', [
        { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
        { k: 'employee', l: 'Employee', primary: true, v: (r) => empName(r.employeeId), f: (r) => '<b>' + esc(empName(r.employeeId)) + '</b><div class="cell-sub">' + esc(r.expenseType) + '</div>' },
        { k: 'details', l: 'Particulars', v: (r) => r.fromTo, f: (r) => esc([r.fromTo, r.clientId && 'Site: ' + clientName(r.clientId)].filter(Boolean).join(' · ')) + (r.officeCategory ? ' <span class="badge">Office · ' + esc(r.officeCategory) + '</span>' : '') + billLink(r) },
        { k: 'km', l: 'KM × rate', r: true, v: (r) => num(r.km), f: (r) => r.km ? esc(r.km) + ' × ' + inr(r.rate) : '' },
        { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
      ], list_, { actions: (r) => rowActions('EmployeeExpenses', r), name: 'Employee expenses ' + st.month, sort: { k: 'date', dir: 'desc' }, empty: 'No expenses for this month' }) + '</div>';
      h += expPaysTable('sal-exppay', monthPaid.filter((x) => (!st.emp || x.employeeId === st.emp) && matchQ('salary', empName(x.employeeId), x.notes)), 'Paid expenses (conveyance) · ' + fmtMonth(st.month), true);
    } else if (st.tab === 'advances') {
      const adv = rows('SalaryAdvances').filter((a) => (st.scope === 'all' || a.salaryMonth === st.month) && (!st.emp || a.employeeId === st.emp) && matchQ('salary', empName(a.employeeId), a.notes));
      if (st.scope !== 'all') {
        // Day Book (money actually paid) vs what is written in the employee's own tab
        const tab = (S.tabAdvances || {})[st.month] || {};
        const ids = Array.from(new Set(rows('SalaryAdvances').filter((a) => a.salaryMonth === st.month).map((a) => a.employeeId).concat(Object.keys(tab))));
        const chk = ids.map((id) => ({ id, name: empName(id), book: sum(rows('SalaryAdvances').filter((a) => a.salaryMonth === st.month && a.employeeId === id), 'amount'), tab: id in tab ? num(tab[id]) : null }));
        const bad = chk.filter((x) => x.tab !== null && Math.abs(x.book - x.tab) > 0.5);
        if (chk.length) {
          h += '<div class="card" style="margin-bottom:12px"><div class="card-head"><h2>Check · ' + esc(fmtMonth(st.month)) + '</h2>' + (bad.length ? '<span class="badge bad">⚠ ' + bad.length + ' to check</span>' : '<span class="badge good">All match</span>') + '</div>' + dataTable('adv-check', [
            { k: 'name', l: 'Employee', primary: true, f: (x) => '<b>' + esc(x.name) + '</b>' },
            { k: 'book', l: 'Advances (Day Book / dashboard)', r: true, total: true, v: (x) => x.book, f: (x) => inr(x.book) },
            { k: 'tab', l: 'In employee’s own sheet tab', r: true, v: (x) => x.tab || 0, f: (x) => (x.tab === null ? '<span class="muted">no tab</span>' : inr(x.tab)) },
            { k: 'diff', l: 'Difference', r: true, v: (x) => (x.tab === null ? 0 : x.book - x.tab), f: (x) => (x.tab === null ? '' : Math.abs(x.book - x.tab) > 0.5 ? '<span class="neg">⚠ ' + inr(x.book - x.tab) + '</span>' : '<span class="pos">✓</span>') },
          ], chk, { name: 'Advance check', sort: { k: 'name', dir: 'asc' } }) +
            '<p class="small muted" style="margin:8px 14px">The salary uses the Day Book (money actually paid). A difference means a line is in one place and not the other — open the employee below to see each advance.</p></div>';
        }
      }
      h += '<div class="filters">' + '<input class="input" type="month" data-filter="month" value="' + esc(st.month) + '" aria-label="Salary month"' + (st.scope === 'all' ? ' disabled' : '') + '>' + (st.scope === 'all' ? '' : rangeTag(st.month)) + selectFilter('salary', 'scope', 'Selected month', [['all', 'All months']]) + searchFilter('salary', 'Search…') + selectFilter('salary', 'emp', 'All employees', emps.map((e) => [e.id, e.name])) + csvBtn('advances') + '</div>';
      h += '<div class="card">' + dataTable('advances', [
        { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
        { k: 'employee', l: 'Employee', primary: true, v: (r) => empName(r.employeeId), f: (r) => '<b>' + esc(empName(r.employeeId)) + '</b>' + (r.notes ? '<div class="cell-sub">' + esc(r.notes) + '</div>' : '') },
        { k: 'salaryMonth', l: 'Deduct from', f: (r) => esc(fmtMonth(r.salaryMonth)), csv: (r) => r.salaryMonth },
        { k: 'mode', l: 'Mode', f: (r) => esc(r.mode) },
        { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
      ], adv, { actions: (r) => rowActions('SalaryAdvances', r), name: 'Advances', sort: { k: 'date', dir: 'desc' }, empty: 'No advances given' }) + '</div>';
    } else {
      const pays = rows('SalaryPayments').filter((r) => (st.scope === 'all' || r.salaryMonth === st.month) && (!st.emp || r.employeeId === st.emp));
      h += '<div class="filters">' + '<input class="input" type="month" data-filter="month" value="' + esc(st.month) + '" aria-label="Salary month"' + (st.scope === 'all' ? ' disabled' : '') + '>' + (st.scope === 'all' ? '' : rangeTag(st.month)) + selectFilter('salary', 'scope', 'Selected month', [['all', 'All months']]) + selectFilter('salary', 'emp', 'All employees', emps.map((e) => [e.id, e.name])) + csvBtn('salary-history') + '</div>';
      h += '<div class="card">' + dataTable('salary-history', [
        { k: 'salaryMonth', l: 'Month', f: (r) => esc(fmtMonth(r.salaryMonth)), csv: (r) => r.salaryMonth },
        { k: 'employee', l: 'Employee', primary: true, v: (r) => empName(r.employeeId), f: (r) => '<b>' + esc(empName(r.employeeId)) + '</b>' },
        { k: 'netPayable', l: 'Net payable', r: true, total: true, v: (r) => num(r.netPayable), f: (r) => inr(r.netPayable) },
        { k: 'paidAmount', l: 'Paid', r: true, total: true, v: (r) => num(r.paidAmount), f: (r) => inr(r.paidAmount) },
        { k: 'paidDate', l: 'Paid on', f: (r) => esc(fmtDate(r.paidDate)) + '<div class="cell-sub">' + esc(r.mode) + '</div>', csv: (r) => r.paidDate },
      ], pays, { actions: (r) => rowActions('SalaryPayments', r), name: 'Salary payments', sort: { k: 'salaryMonth', dir: 'desc' }, empty: 'No salary paid yet' }) + '</div>';
    }
    return h;
  }

  viewSalary.after = function () {
    const src = S.settings.employeeSource;
    if (src && src.tab && canWrite() && !S.autoSynced) {
      S.autoSynced = true;
      syncEmployees(true).catch((e) => toast(e.message, true));
    }
  };

  // Salary from a month on: older months keep the old salary, newer ones use the new one.
  function salaryHistCard(e) {
    const h = salaryHist(e);
    const cur = cycleOf(today());
    const lines = h.length ? h : [{ from: '', salary: num(e.monthlySalary) }];
    let out = '<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>Salary history</h2><span class="small muted">now ' + inr(salaryAt(e, cur)) + '/month</span></div><div class="card-body">' +
      '<div class="table-wrap"><table class="data"><thead><tr><th>From salary month</th><th class="r">Monthly salary</th><th></th></tr></thead><tbody>' +
      lines.map((x, i) => '<tr><td>' + (x.from ? esc(fmtMonth(x.from)) + ' <span class="small muted">(' + esc(cycleLabel(x.from)) + ')</span>' : 'From joining' + (e.joiningDate ? ' (' + esc(fmtDate(e.joiningDate)) + ')' : '')) + '</td><td class="r num">' + inr(x.salary) + '</td><td class="r">' +
        (canWrite() && h.length && x.from ? '<button class="btn ghost sm" data-act="sal-del" data-id="' + esc(e.id) + '" data-i="' + i + '">' + icon('trash') + '</button>' : '') + '</td></tr>').join('') + '</tbody></table></div>';
    if (canWrite()) {
      out += '<div class="filters" style="margin:12px 0 0;align-items:flex-end"><label class="field" style="margin:0">New salary from (salary month)<input class="input" type="month" id="sal-from" value="' + esc(cur) + '"></label>' +
        '<label class="field" style="margin:0">New monthly salary (₹)<input class="input" type="number" id="sal-amt" min="1" step="1"></label>' +
        '<button class="btn primary" data-act="sal-add" data-id="' + esc(e.id) + '">Change salary</button></div>' +
        '<p class="small muted" style="margin:8px 0 0">Salary month = 10th to 9th (October = 10 Oct – 9 Nov). Months before the change keep the old salary. Clear the month to set the salary “From joining”.</p>';
    }
    return out + '</div></div>';
  }

  function viewEmployee(id) {
    const e = byId('Employees', id);
    if (!e) return '<a class="back" href="#/salary">' + icon('back') + 'Employees & salary</a><div class="empty">Employee not found</div>';
    const st = ui('employee');
    if (st.id !== id) { S.ui.employee = { id: id, month: ui('salary').month || lastMonth() }; }
    const month = ui('employee').month;
    const s = salaryFor(e, month);
    const rate = num(e.perKmRate) || num(S.settings.company.perKmRate);

    let h = '<a class="back no-print" href="#/salary">' + icon('back') + 'Employees & salary</a>';
    h += '<div class="card" style="margin-bottom:16px"><div class="detail-head"><div><h1>' + esc(e.name) + ' ' + statusBadge(e.status) + '</h1><div class="detail-meta">' +
      [e.empCode, e.designation, e.phone && '📞 ' + e.phone, e.joiningDate && 'Joined ' + fmtDate(e.joiningDate), e.leavingDate && 'Left ' + fmtDate(e.leavingDate), 'Salary ' + inr(salaryAt(e, cycleOf(today()))) + '/month', 'Bike ' + inr(rate) + '/km']
        .filter(Boolean).map((x) => '<span>' + esc(x) + '</span>').join('') + '</div></div>' +
      '<div class="page-actions">' + (canWrite() ? '<button class="btn" data-act="edit" data-t="Employees" data-id="' + esc(e.id) + '">' + icon('edit') + 'Edit</button>' : '') +
      '<button class="btn" data-act="print">' + icon('print') + 'Print</button></div></div></div>';
    h += ledgerCard(e, 'employee');
    h += salaryHistCard(e);
    // older months whose salary was paid only in part: still owed to the employee
    // (only from the month before the first Salary Sheet: older months' records are not complete)
    const firstSheet = Object.keys(S.salarySheet || {}).sort()[0];
    const fromM = firstSheet ? addMonths(firstSheet, -1) : addMonths(month, -3);
    const older = [];
    for (let i = 1; i <= 6; i++) {
      const om = addMonths(month, -i);
      if (om < fromM || (e.joiningDate && cycleRange(om).to < e.joiningDate)) break;
      const os = salaryFor(e, om);
      if (os.pay && os.balance > 0.5) older.push(os);
    }
    if (older.length) {
      h += '<div class="notice" style="margin:0 0 12px"><b>Older salary still due: ' + inr(sum(older, 'balance')) + '</b> — pay it with this salary, and record it on that month:<ul style="margin:6px 0 0;padding-left:18px">' +
        older.map((os) => '<li>' + esc(fmtMonth(os.month)) + ': ' + inr(os.balance) + ' left (net ' + inr(os.net) + ', paid ' + inr(os.paid) + ')' + (canWrite() ? ' <a href="#" data-act="pay" data-id="' + esc(e.id) + '" data-month="' + os.month + '">Edit ' + esc(fmtMonth(os.month)) + ' payment</a>' : '') + '</li>').join('') + '</ul></div>';
    }

    h += '<div class="filters"><input class="input" type="month" data-filter="month" value="' + esc(month) + '" aria-label="Month">' + rangeTag(month) +
      addBtn('EmployeeExpenses', 'Add expense', { employeeId: e.id, salaryMonth: month }) + addBtn('ExpensePayments', 'Paid expense', { employeeId: e.id, salaryMonth: month }) + addBtn('MoneyIn', LEDGER_RE.test(e.designation || '') ? 'Money given to company' : 'Advance returned', LEDGER_RE.test(e.designation || '') ? { fromType: 'Director / owner', employeeId: e.id } : { fromType: 'Employee', employeeId: e.id, type: 'Advance returned' }) + (LEDGER_RE.test(e.designation || '') ? addBtn('MoneyOut', 'Paid to ' + String(e.name || '').split(/\s+/)[0], { type: MONEYOUT_TYPES[0], employeeId: e.id }) : '') + addBtn('SalaryAdvances', 'Give advance', { employeeId: e.id, salaryMonth: month }) + '</div>';

    const status = slipStatus(s);
    h += '<div class="two-col"><div class="card"><div class="card-head"><h2>Salary slip · ' + esc(fmtMonth(month)) + ' <span class="small muted">(' + esc(cycleLabel(month)) + ')</span></h2>' + statusBadge(status) + '</div><div class="card-body"><div class="breakdown">' +
      slipRows(s, month) +
      '</div>' + (canWrite() ? '<div style="margin-top:16px"><button class="btn ' + (s.pay ? '' : 'primary') + '" data-act="pay" data-id="' + esc(e.id) + '" data-month="' + month + '">' + icon('pay') + (s.pay ? 'Edit payment' : 'Pay salary') + '</button>' +
        // a payment typed in the dashboard (not from the Day Book) can be removed here
        (s.pay && !/\[daybook\]/.test(s.pay.notes || '') ? ' <button class="btn danger" data-act="del" data-t="SalaryPayments" data-id="' + esc(s.pay.id) + '" title="Remove this payment entry (typed in the dashboard)">' + icon('trash') + 'Delete payment</button>' : '') + '</div>' : '') +
      '</div></div>';

    const hist = [];
    for (let i = 0; i < 12; i++) {
      const m = addMonths(cycleOf(today()), -i);
      if (e.joiningDate && cycleRange(m).to < e.joiningDate) break;
      const hs = salaryFor(e, m);
      if (slipStatus(hs) === 'Not due' && m < lastMonth()) continue; // not on the payroll yet (no Salary Sheet lists them)
      hist.push(Object.assign({ id: m }, hs));
    }
    h += '<div class="card"><div class="card-head"><h2>Last 12 months</h2></div><div class="card-body">' + dataTable('emp-hist', [
      { k: 'month', l: 'Month', primary: true, f: (x) => esc(fmtMonth(x.month)) },
      { k: 'net', l: 'Net', r: true, v: (x) => x.net, f: (x) => inr(x.net) + (x.overOut ? '<div class="cell-sub">' + inr(x.overOut) + ' cut from ' + esc(fmtMonth(x.overTo)) + '</div>' : '') },
      { k: 'paid', l: 'Paid', r: true, v: (x) => x.paid, f: (x) => (x.pay ? inr(x.paid) + (slipStatus(x) === 'Partial' ? '<div class="cell-sub">bal ' + inr(x.balance) + '</div>' : '') : slipStatus(x) === 'Paid' ? statusBadge('Paid') + '<div class="cell-sub">covered by advances</div>' : statusBadge(slipStatus(x))) },
    ], hist, { onRow: 'emp-month' }) + '</div></div></div>';

    h += paymentsTable('emp-pays', (S.salaryLines || []).filter((x) => x.employeeId === e.id), month);
    h += '<h2 style="margin:8px 0 10px">Expenses · ' + esc(fmtMonth(month)) + '</h2>';
    // the same expense entered twice (all months), each with a one-click delete of the extra copy
    const dups = expenseDups(e.id);
    if (dups.length) h += dupNotice(dups, false);
    // rows of the employee's expense tab that were NOT counted — so nothing is missed quietly
    const skipped = ((S.tabSkipped || {})[e.id] || []).filter((x) => !x.date || cycleOf(x.date) === month || cycleOf(x.date) === addMonths(month, -1));
    if (skipped.length) {
      h += '<div class="notice" style="margin:0 0 12px"><b>⚠ ' + skipped.length + ' line' + (skipped.length > 1 ? 's' : '') + ' in the sheet ' + (skipped.length > 1 ? 'are' : 'is') + ' not counted (' + inr(sum(skipped, 'amount')) + ')</b> — correct ' + (skipped.length > 1 ? 'them' : 'it') + ' in the sheet and press Sync:<ul style="margin:6px 0 0;padding-left:18px">' +
        skipped.map((x) => '<li>“' + esc(x.tab) + '” row ' + x.row + (x.date ? ' · ' + esc(fmtDate(x.date)) : '') + ' · ' + esc(x.text) + ' · <b>' + inr(x.amount) + '</b><div class="cell-sub">' + esc(x.reason) + '</div></li>').join('') + '</ul></div>';
    }
    h += '<div class="card" style="margin-bottom:16px">' + dataTable('emp-exp', [
      { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)) },
      { k: 'expenseType', l: 'Expense', primary: true, f: (r) => '<b>' + esc(r.expenseType) + '</b><div class="cell-sub">' + esc([r.fromTo, r.clientId && clientName(r.clientId), r.notes].filter(Boolean).join(' · ')) + '</div>' },
      { k: 'km', l: 'Km × rate', r: true, f: (r) => r.km ? esc(r.km) + ' km × ' + inr(r.rate) : '' },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], s.exp, { actions: (r) => rowActions('EmployeeExpenses', r), sort: { k: 'date', dir: 'desc' }, empty: 'No expenses this month' }) + '</div>';
    h += expPaysTable('emp-exppay', s.expPays, 'Paid expenses (conveyance) · ' + fmtMonth(month), false);
    h += '<h2 style="margin:8px 0 10px">Advances · ' + esc(fmtMonth(month)) + '</h2>';
    h += '<div class="card">' + dataTable('emp-adv', [
      { k: 'date', l: 'Date', primary: true, f: (r) => esc(fmtDate(r.date)) },
      { k: 'mode', l: 'Mode', f: (r) => esc(r.mode) + (r.notes ? '<div class="cell-sub">' + esc(r.notes) + '</div>' : '') },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], s.adv, { actions: (r) => rowActions('SalaryAdvances', r), sort: { k: 'date', dir: 'desc' }, empty: 'No advances this month' }) + '</div>';
    return h;
  }

  // ---------------------------------------------------------------------------
  // Employee expenses
  // ---------------------------------------------------------------------------
  function viewExpenses() {
    const st = ui('expenses');
    const p = periodRange(st);
    const inPeriod = rows('EmployeeExpenses').filter((r) => inRange(r.date, p));
    const filtered = inPeriod.filter((r) => (!st.emp || r.employeeId === st.emp) && (!st.type || r.expenseType === st.type) &&
      matchQ('expenses', empName(r.employeeId), r.expenseType, r.fromTo, clientName(r.clientId), r.notes));
    const byType = {};
    filtered.forEach((r) => { byType[r.expenseType] = (byType[r.expenseType] || 0) + num(r.amount); });
    const kmTotal = sum(filtered, 'km');

    let h = pageHead('Employee expenses', 'Travel (₹' + esc(num(S.settings.company.perKmRate)) + '/km by bike), fuel, food and other spending — added to salary', csvBtn('expenses') + addBtn('EmployeeExpenses', 'Add expense'));
    h += '<div class="filters">' + periodControls('expenses') + searchFilter('expenses', 'Search…') +
      selectFilter('expenses', 'emp', 'All employees', rows('Employees').map((e) => [e.id, e.name])) +
      selectFilter('expenses', 'type', 'All types', usedOpts(rows('EmployeeExpenses'), 'expenseType', ui('expenses').type)) + '</div>';
    h += '<div class="chips"><div class="chip"><span class="k">Total</span><span class="v num">' + inr(sum(filtered, 'amount')) + '</span></div>' +
      (kmTotal ? '<div class="chip"><span class="k">Distance travelled</span><span class="v num">' + kmTotal.toLocaleString('en-IN') + ' km</span></div>' : '') +
      Object.keys(byType).sort((a, b) => byType[b] - byType[a]).map((k) => '<div class="chip"><span class="k">' + esc(k) + '</span><span class="v num">' + inr(byType[k]) + '</span></div>').join('') + '</div>';
    h += '<div class="card">' + dataTable('expenses', [
      { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)), csv: (r) => r.date },
      { k: 'employee', l: 'Employee', primary: true, v: (r) => empName(r.employeeId), f: (r) => '<b>' + esc(empName(r.employeeId)) + '</b><div class="cell-sub">' + esc(r.expenseType) + '</div>' },
      { k: 'details', l: 'Details', v: (r) => r.fromTo || r.notes, f: (r) => esc([r.fromTo, r.clientId && 'Site: ' + clientName(r.clientId)].filter(Boolean).join(' · ')) + (r.notes ? '<div class="cell-sub">' + esc(r.notes) + '</div>' : '') },
      { k: 'km', l: 'Km × rate', r: true, v: (r) => num(r.km), f: (r) => r.km ? esc(r.km) + ' × ' + inr(r.rate) : '' },
      { k: 'salaryMonth', l: 'Salary month', f: (r) => esc(fmtMonth(r.salaryMonth)), csv: (r) => r.salaryMonth },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], filtered, { actions: (r) => rowActions('EmployeeExpenses', r), name: 'Employee expenses', sort: { k: 'date', dir: 'desc' }, empty: 'No employee expenses in this period' }) + '</div>';
    return h;
  }

  // ---------------------------------------------------------------------------
  // Sheet data — read-only view of the spreadsheet's other tabs
  // ---------------------------------------------------------------------------
  const cellNum = (v) => {
    const t = String(v).replace(/[₹,\s]/g, '').replace(/^Rs\.?/i, '');
    return t !== '' && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  };

  const colLetter = (j) => { let n = j + 1; let out = ''; while (n) { const m = (n - 1) % 26; out = String.fromCharCode(65 + m) + out; n = Math.floor((n - 1) / 26); } return out; };
  const filledCell = (v) => String(v === undefined || v === null ? '' : v).trim() !== '';

  // Turn raw tab values into header + records, remembering real sheet row numbers.
  function parseTab(rows, rowNums) {
    const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
    const nonEmpty = (r) => r.some(filledCell);
    const usedCols = [];
    for (let j = 0; j < width; j++) if (rows.some((r) => filledCell(r[j]))) usedCols.push(j);
    const hi = rows.findIndex((r) => nonEmpty(r) && usedCols.filter((j) => filledCell(r[j])).length >= Math.min(2, usedCols.length));
    if (hi < 0) return { width: width, usedCols: [], headerRow: 0, header: [], title: '', records: [], label: () => '' };
    const header = rows[hi];
    const label = (j) => String(header[j] || '').trim() || 'Column ' + colLetter(j);
    const records = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const rn = rowNums && rowNums[i] ? rowNums[i] : i + 1;
      if (nonEmpty(rows[i])) records.push({ id: String(rn), rowNum: rn, raw: rows[i], sig: rows[i].join('\u0001') });
    }
    return {
      width: width, usedCols: usedCols, headerRow: hi + 1, header: header, label: label, records: records,
      title: rows.slice(0, hi).filter(nonEmpty).map((r) => r.filter(filledCell).join(' ')).join(' · '),
    };
  }

  function loadSheetTab(name, after, quiet) {
    if (S.sheetBusy && quiet) return Promise.resolve();
    S.sheetBusy = true;
    const same = S.sheet && S.sheet.name === name && S.sheet.rows;
    if (!quiet || !same) { S.sheet = Object.assign(S.sheet || {}, { loading: true, error: '' }); renderPage(); }
    else S.sheet.refreshing = true;
    S.sheetStale = false;
    const typing = () => document.activeElement && document.activeElement.matches && document.activeElement.matches('#page input:not([type=search]), #page textarea');
    return api('sheetTabs', { name: name || '' }).then((r) => {
      // rows not seen before on this tab (first visit: nothing is "new")
      S.sheetSeen = S.sheetSeen || {};
      const seen = S.sheetSeen[r.name];
      const t = parseTab(r.rows, r.rowNums);
      const fresh = {};
      if (seen) t.records.forEach((x) => { if (!seen.has(x.sig)) fresh[x.sig] = Date.now(); });
      const keep = S.sheet && S.sheet.name === r.name ? (S.sheet.fresh || {}) : {};
      Object.keys(keep).forEach((k) => { if (Date.now() - keep[k] < 10 * 60000) fresh[k] = fresh[k] || keep[k]; });
      S.sheetSeen[r.name] = new Set(t.records.map((x) => x.sig));
      S.sheet = { tabs: r.tabs, appTabs: r.appTabs || [], readOnly: !!r.readOnly, fromFile: r.fromFile || '', oldCopy: !!r.oldCopy, name: r.name, rows: r.rows, rowNums: r.rowNums || null, total: r.totalRows || 0, loading: false, refreshing: false, error: '', at: Date.now(), fresh: fresh };
      S.sheetBusy = false;
      const nNew = Object.keys(fresh).filter((k) => !keep[k]).length;
      if (quiet && nNew) toast(nNew + ' new row' + (nNew > 1 ? 's' : '') + ' in ' + r.name);
      if (after) after();
      if (route().page === 'sheet' && !(quiet && typing())) renderPage();
    }).catch((e) => {
      S.sheetBusy = false;
      S.sheet = Object.assign(S.sheet || {}, { loading: false, refreshing: false, error: quiet && same ? '' : e.message });
      if (route().page === 'sheet' && !quiet) renderPage();
    });
  }

  // "12/10/2026", "2026-10-12", "12-Oct-2026", "Oct 12, 2026" → yyyy-mm-dd ('' if not a date). dmy: day first.
  const MON3 = 'janfebmaraprmayjunjulaugsepoctnovdec';
  function sheetDate(v, dmy) {
    const t = String(v || '').trim();
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
    if (m) {
      let d = Number(m[1]), mo = Number(m[2]);
      if (!dmy || mo > 12) { if (d <= 12 && !(dmy && mo > 12)) { const x = d; d = mo; mo = x; } }
      if (mo > 12 || d > 31 || mo < 1 || d < 1) return '';
      const y = m[3].length === 2 ? '20' + m[3] : m[3];
      return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
    }
    m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s.\/-]*([a-z]{3})[a-z]*[\s.\/,'-]*(\d{2,4})$/i) || null;
    if (m && MON3.indexOf(m[2].toLowerCase()) % 3 === 0) return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + ('0' + (MON3.indexOf(m[2].toLowerCase()) / 3 + 1)).slice(-2) + '-' + ('0' + m[1]).slice(-2);
    m = t.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i);
    if (m && MON3.indexOf(m[1].toLowerCase()) % 3 === 0) return m[3] + '-' + ('0' + (MON3.indexOf(m[1].toLowerCase()) / 3 + 1)).slice(-2) + '-' + ('0' + m[2]).slice(-2);
    return '';
  }
  // Day first unless a value shows otherwise (second number above 12).
  function dayFirst(vals) {
    let dm = 0, md = 0;
    vals.forEach((v) => { const m = String(v).trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-]\d{2,4}$/); if (m) { if (Number(m[1]) > 12) dm++; if (Number(m[2]) > 12) md++; } });
    return md > dm ? false : true;
  }

  const APP_TAB_LABEL = {
    SalaryPayments: 'Salary payments', SalaryAdvances: 'Salary advances', EmployeeExpenses: 'Employee expenses', ClientPayments: 'Client payments',
    ClientWork: 'Site costs', OfficeExpenses: 'Office expenses', Clients: 'Clients', Attendance: 'Attendance', LeaveRequests: 'Leave requests', Documents: 'Documents',
  };
  // employeeId / clientId cells of the dashboard's own tabs → the person's name
  function idName(field, v) {
    if (!v) return v;
    if (field === 'employeeId') { const e = rows('Employees').find((x) => x.id === v); return e ? e.name : v; }
    if (field === 'clientId') { const c = rows('Clients').find((x) => x.id === v); return c ? c.name : v; }
    return v;
  }
  const isLinkedTab = (name) => S.settings && S.settings.employeeSource && S.settings.employeeSource.tab === name;

  function viewSheet() {
    const sh = S.sheet;
    const hiddenTabs = (S.settings && S.settings.hiddenTabs) || [];
    const isHidden = sh && hiddenTabs.includes(sh.name);
    let h = pageHead('Sheet data', 'All other tabs of the Google Sheet — view, add, edit and delete rows',
      (isAdmin() && sh && sh.name && !sh.readOnly ? '<button class="btn" data-act="sheet-hide">' + (isHidden ? 'Show to everyone' : 'Hide from non-admins') + '</button>' : '') +
      (sh && sh.at ? '<span class="muted small" style="align-self:center">' + (sh.refreshing ? 'Updating…' : 'Live · updated ' + new Date(sh.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })) + '</span>' : '') +
      '<button class="btn" data-act="sheet-reload">' + icon('refresh') + 'Refresh</button>');
    if (!sh || (sh.loading && !sh.tabs)) {
      return h + '<div class="loading" style="min-height:200px"><div class="spinner"></div><div>Reading the sheet…</div></div>';
    }
    if (sh.error && !sh.tabs) {
      const old = /Unknown action/.test(sh.error);
      return h + '<div class="card"><div class="card-body"><div class="form-error">' + esc(sh.error) + '</div>' +
        (old ? '<p class="muted">The Apps Script code is older than this page. Paste the latest <code>Code.gs</code> and deploy a <b>New version</b>.</p>' : '') + '</div></div>';
    }
    const appTabs = sh.appTabs || [];
    if (!sh.tabs.length && !appTabs.length) return h + '<div class="card"><div class="empty">The sheet has no other tabs besides the app’s own tabs. Add a tab in Google Sheets and press Refresh.</div></div>';
    const allTabs = sh.tabs.concat(appTabs);
    const tabLabel = (t) => (appTabs.includes(t) ? '📱 ' + (APP_TAB_LABEL[t] || t) : t);

    h += '<div class="tab-pills" role="tablist">' + sh.tabs.map((t) => '<button role="tab" title="' + esc(t) + '" data-act="sheet-tab" data-id="' + esc(t) + '" class="' + (t === sh.name ? 'active' : '') + '">' + esc(t) +
      (isLinkedTab(t) ? ' · Employees' : '') + (hiddenTabs.includes(t) ? ' 🔒' : '') + '</button>').join('') + '</div>' +
      (appTabs.length ? '<div class="small muted tab-pills-hint" style="margin:-8px 0 6px">Dashboard entries (every save in the dashboard lands here — view only):</div><div class="tab-pills" role="tablist">' + appTabs.map((t) => '<button role="tab" data-act="sheet-tab" data-id="' + esc(t) + '" class="' + (t === sh.name ? 'active' : '') + '">' + esc(tabLabel(t)) + '</button>').join('') + '</div>' : '') +
      '<label class="field tab-pick">Sheet tab (' + allTabs.length + ')<select class="input" data-act-change="sheet-tab">' +
      allTabs.map((t) => '<option value="' + esc(t) + '"' + (t === sh.name ? ' selected' : '') + '>' + esc(tabLabel(t)) + '</option>').join('') + '</select></label>';
    const ro = !!sh.readOnly || !canWrite();
    if (sh.loading) return h + '<div class="loading" style="min-height:200px"><div class="spinner"></div></div>';
    if (sh.error) h += '<div class="form-error" style="margin-bottom:12px">' + esc(sh.error) + '</div>';

    const t = parseTab(sh.rows, sh.rowNums);
    if (isHidden) h += '<div class="notice" style="margin:0 0 12px">🔒 Hidden: only Admins can see this tab.</div>';
    if (sh.fromFile) h += '<div class="notice" style="margin:0 0 12px">📒 From the accountant’s spreadsheet “' + esc(sh.fromFile) + '” — the one the dashboard reads.' + (sh.oldCopy ? ' The “' + esc(sh.name) + '” tab inside the office sheet is an old copy that is not used — it can be deleted.' : '') + '</div>';
    if (sh.readOnly) h += '<div class="notice" style="margin:0 0 12px">📱 The dashboard’s own record of ' + esc(APP_TAB_LABEL[sh.name] || sh.name) + '. Add or change these on their dashboard page; money entries are also written into the Day Book.</div>';
    if (isLinkedTab(sh.name)) {
      h += '<div class="notice" style="margin:0 0 12px">This tab is linked to <a href="#/salary"><b>Employees &amp; salary</b></a>. Rows you add or edit here are synced to the employee list automatically.</div>';
    }
    if (!t.usedCols.length) {
      return h + '<div class="card"><div class="empty">This tab is empty.' + (!ro ? ' Add columns to create the header row.<div style="margin-top:12px"><button class="btn primary" data-act="sheet-addcol">' + icon('plus') + 'Add column</button></div>' : '') + '</div></div>';
    }
    // The first column that holds dates (by name or by its values) orders the rows: newest first.
    let dateJ = -1, dmy = true;
    // the dashboard's own check column (a hash) means nothing to people
    const shownCols = t.usedCols.filter((j) => !/^app sync$/i.test(t.label(j)) && !(sh.readOnly && /^(id|createdBy|updatedBy|passwordHash|salt|data|logs|fileId|hash)$/.test(t.label(j))));
    const colInfo = shownCols.map((j) => {
      const vals = t.records.map((r) => r.raw[j]).filter(filledCell);
      const d1 = dayFirst(vals);
      const dates = vals.filter((v) => sheetDate(v, d1)).length;
      const isDate = vals.length > 0 && (dates / vals.length >= 0.6 || (/date|dated|\bon\b/i.test(t.label(j)) && dates / vals.length >= 0.3));
      if (isDate && dateJ < 0) { dateJ = j; dmy = d1; }
      return { j: j, vals: vals, isDate: isDate, dmy: d1 };
    });
    const st = ui('sheet');
    if (st.tabFor !== sh.name) { st.tabFor = sh.name; st.col = ''; st.onlyNew = ''; if (!st.period) st.period = 'all'; }
    const iso = (r) => (dateJ >= 0 ? sheetDate(r.raw[dateJ], dmy) : '');
    const cols = [{ k: 'row', l: '#', r: true, v: (r) => r.rowNum, f: (r) => '<span class="muted small">' + r.rowNum + '</span>' + (sh.fresh && sh.fresh[r.sig] ? ' <span class="badge good">New</span>' : ''), csv: (r) => r.rowNum, plain: true }].concat(colInfo.map((c, n) => {
      const j = c.j;
      const k = 'c' + j;
      const vals = c.vals;
      const numeric = !c.isDate && vals.length > 0 && vals.filter((v) => cellNum(v) !== null).length / vals.length >= 0.8;
      const lbl = t.label(j);
      const isPhone = /phone|mobile|contact|number/i.test(lbl);
      const money = numeric && !isPhone && !/id|code|no\.?$|qty|quantity|km/i.test(lbl);
      return {
        k: k, l: lbl, r: numeric && !isPhone, primary: n === 0,
        // dates sort as dates (newest first works across months), row number breaks ties
        v: (r) => (c.isDate ? (sheetDate(r.raw[j], c.dmy) || '0000') + '|' + String(r.rowNum).padStart(6, '0') : numeric && !isPhone ? (cellNum(r.raw[j]) || 0) : String(r.raw[j] || '')),
        f: (r) => (sh.readOnly ? esc(idName(lbl, r.raw[j])) : esc(r.raw[j])),
        total: money && vals.length > 1,
        csv: (r) => r.raw[j],
      };
    }));
    const q = (st.q || '').trim().toLowerCase();
    const range = dateJ >= 0 && st.period !== 'all' ? periodRange(st) : null;
    const list_ = t.records.filter((r) => {
      if (st.onlyNew && !(sh.fresh && sh.fresh[r.sig])) return false;
      if (range) { const d = iso(r); if (!d || (range.from && d < range.from) || (range.to && d > range.to)) return false; }
      if (!q) return true;
      const inCols = st.col !== '' && st.col !== undefined ? [Number(st.col)] : t.usedCols;
      return inCols.map((j) => r.raw[j]).join(' ').toLowerCase().includes(q);
    }).sort((a, b) => b.rowNum - a.rowNum); // latest row first
    const nFresh = Object.keys(sh.fresh || {}).length;
    const last = t.records.length ? t.records.reduce((m, r) => (r.rowNum > m.rowNum ? r : m), t.records[0]) : null;
    const newestDate = dateJ >= 0 ? t.records.map(iso).filter(Boolean).sort().pop() : '';
    h += (t.title ? '<p class="muted" style="margin-top:0">' + esc(t.title) + '</p>' : '');
    if (sh.rowNums && sh.total) h += '<div class="notice" style="margin:0 0 12px">This tab has ' + sh.total + ' rows; the latest ' + (sh.rows.length - (sh.rowNums ? sh.rowNums.filter((x, i) => i < sh.rows.length && x <= 20).length : 0)) + ' are shown.</div>';
    h += '<div class="kpis" style="margin-bottom:12px">' +
      kpi('Rows', String(t.records.length), list_.length === t.records.length ? 'all shown' : list_.length + ' match the filters') +
      kpi('Latest entry', last ? 'Row ' + last.rowNum : '—', last ? esc(t.usedCols.map((j) => last.raw[j]).filter(filledCell).slice(0, 3).join(' · ')).slice(0, 80) : '') +
      (newestDate ? kpi('Newest date', fmtDate(newestDate), 'in “' + esc(t.label(dateJ)) + '”') : '') +
      kpi('New since you opened', String(nFresh), nFresh ? '<a href="#" data-act="sheet-only-new">' + (st.onlyNew ? 'show all rows' : 'show only these') + '</a>' : 'auto-checks every 30 s') + '</div>';
    h += '<div class="filters">' + searchFilter('sheet', 'Search in ' + sh.name + '…') +
      selectFilter('sheet', 'col', 'In all columns', t.usedCols.map((j) => [String(j), 'Only in “' + t.label(j) + '”'])) +
      (dateJ >= 0 ? periodControls('sheet', 'all') : '') +
      '<span class="muted small">' + list_.length + ' of ' + t.records.length + ' rows</span>' +
      csvBtn('sheet-tab') + (!ro ? '<button class="btn sm" data-act="sheet-addcol">' + icon('plus') + 'Column</button><button class="btn primary" data-act="sheet-add">' + icon('plus') + 'Add row</button>' : '') + '</div>';
    h += '<div class="card">' + dataTable('sheet-tab', cols, list_, {
      name: sh.name,
      sort: { k: 'row', dir: 'desc' }, // the entry added last is on top
      rowClass: (r) => (sh.fresh && sh.fresh[r.sig] ? 'row-new' : ''),
      empty: t.records.length ? 'No rows match the filters' : 'No rows yet',
      actions: ro ? null : (r) => '<button class="btn ghost sm icon" title="Edit" data-act="sheet-edit" data-id="' + r.rowNum + '">' + icon('edit') + '</button>' +
        '<button class="btn ghost sm icon danger" title="Delete" data-act="sheet-del" data-id="' + r.rowNum + '">' + icon('trash') + '</button>',
    }) + '</div>';
    h += '<p class="small muted">The entry added last is on top' + (dateJ >= 0 ? ' — click “' + esc(t.label(dateJ)) + '” to order by date' : '') + ', or any other column name to sort by it. The page re-reads the sheet when you open it, after any save or sync, and every 30 seconds. Changes are written straight to the "' + esc(sh.name) + '" tab; # is the sheet row number.</p>';
    return h;
  }
  // Always current: re-read when the page opens (quietly, the old rows stay on screen),
  // after anything is saved elsewhere, and every 30 seconds while the page is open.
  viewSheet.after = function () {
    if (!S.sheet || !S.sheet.rows) { if (!S.sheetBusy) loadSheetTab(S.sheet && S.sheet.name || ''); }
    else if (S.sheetNav !== S.navSeq || S.sheetStale || Date.now() - (S.sheet.at || 0) > 60000) loadSheetTab(S.sheet.name, null, true);
    S.sheetNav = S.navSeq;
    if (!S.sheetTimer) {
      S.sheetTimer = setInterval(() => {
        if (route().page !== 'sheet' || !S.user) { clearInterval(S.sheetTimer); S.sheetTimer = null; return; }
        if (document.hidden || document.querySelector('.modal') || !S.sheet || !S.sheet.name) return;
        loadSheetTab(S.sheet.name, null, true);
      }, 30000);
    }
  };

  function afterSheetChange() {
    const name = S.sheet.name;
    S.sheetBusy = false;
    return loadSheetTab(name, null, true).then(() => {
      if (isLinkedTab(name)) return syncEmployees(true).catch((e) => toast(e.message, true));
    });
  }

  function openSheetRow(rowNum) {
    const sh = S.sheet;
    const t = parseTab(sh.rows, sh.rowNums);
    const rec = rowNum ? t.records.find((r) => r.rowNum === rowNum) : null;
    const width = Math.max(t.width, t.usedCols.length ? t.usedCols[t.usedCols.length - 1] + 1 : 0);
    const raw = rec ? rec.raw : new Array(width).fill('');
    const body = '<div class="form-grid">' + t.usedCols.map((j) => {
      const long = String(raw[j] || '').length > 40;
      return '<label class="field' + (long ? ' full' : '') + '">' + esc(t.label(j)) +
        (long ? '<textarea class="input" name="c' + j + '" rows="2">' + esc(raw[j]) + '</textarea>' : '<input class="input" name="c' + j + '" value="' + esc(raw[j]) + '">') + '</label>';
    }).join('') + '</div>' + (rec ? '<p class="small muted" style="margin-bottom:0">Sheet row ' + rec.rowNum + '</p>' : '');
    openModal((rec ? 'Edit row · ' : 'Add row · ') + sh.name, body, {
      submit: rec ? 'Save changes' : 'Add row',
      onSubmit: async (form) => {
        const values = raw.slice();
        while (values.length < width) values.push('');
        t.usedCols.forEach((j) => { values[j] = form.elements['c' + j].value.trim(); });
        await api('sheetRowSave', { name: sh.name, row: rec ? rec.rowNum : 0, values: values, original: rec ? rec.raw : null });
        toast(rec ? 'Row updated' : 'Row added');
        await afterSheetChange();
      },
    });
  }

  async function deleteSheetRow(rowNum) {
    const sh = S.sheet;
    const rec = parseTab(sh.rows, sh.rowNums).records.find((r) => r.rowNum === rowNum);
    if (!rec || !confirm('Delete row ' + rowNum + ' from "' + sh.name + '"? This cannot be undone.')) return;
    try {
      await api('sheetRowDelete', { name: sh.name, row: rowNum, original: rec.raw });
      toast('Row deleted');
      await afterSheetChange();
    } catch (e) { toast(e.message, true); }
  }

  function openAddColumn() {
    const sh = S.sheet;
    const t = parseTab(sh.rows, sh.rowNums);
    openModal('Add column · ' + sh.name, '<label class="field">Column name<input class="input" name="label" placeholder="e.g. Salary"></label>', {
      submit: 'Add column',
      onSubmit: async (form) => {
        await api('sheetAddColumn', { name: sh.name, headerRow: t.headerRow || 1, label: form.label.value });
        toast('Column added');
        await loadSheetTab(sh.name);
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Employees ← linked sheet tab
  // ---------------------------------------------------------------------------
  const EMP_FIELDS = [
    ['name', 'Name', /name/i], ['designation', 'Designation', /designation|post|role|position/i], ['phone', 'Mobile', /mobile|phone|contact/i],
    ['email', 'Email', /mail/i], ['monthlySalary', 'Monthly salary', /salary|ctc|pay/i], ['joiningDate', 'Joining date', /join|doj/i],
    ['perKmRate', 'Rate per km', /km/i], ['bankDetails', 'Bank / UPI', /bank|upi|account|ifsc/i], ['status', 'Status (Active / Inactive)', /status|active/i],
  ];

  function toIsoDate(v) {
    v = String(v || '').trim();
    if (!v) return '';
    let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
    m = v.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
    if (m) return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + pad(m[2]) + '-' + pad(m[1]);
    const d = new Date(v);
    return isNaN(d) ? '' : isoDate(d);
  }

  async function syncEmployees(silent) {
    const src = S.settings.employeeSource;
    if (!src || !src.tab || !canWrite()) return;
    const r = await api('sheetTabs', { name: src.tab });
    if (r.name !== src.tab) throw new Error('Linked tab "' + src.tab + '" was not found in the sheet. Link another tab.');
    const t = parseTab(r.rows);
    const colOf = (lbl) => t.usedCols.find((j) => t.label(j) === lbl);
    const records = t.records.map((rec) => {
      const o = {};
      Object.keys(src.map).forEach((f) => {
        const j = colOf(src.map[f]);
        if (j === undefined) return;
        let v = String(rec.raw[j] === undefined ? '' : rec.raw[j]).trim();
        if (f === 'monthlySalary' || f === 'perKmRate') { const n = cellNum(v); v = n === null ? '' : n; }
        else if (f === 'joiningDate') v = toIsoDate(v);
        else if (f === 'email') v = v.toLowerCase();
        else if (f === 'status') v = v ? (/inactive|left|resign|^no$/i.test(v) ? 'Inactive' : 'Active') : '';
        o[f] = v;
      });
      return o;
    }).filter((o) => o.name);
    const res = await api('importEmployees', { records: records, source: src.tab });
    S.data.Employees = res.records;
    S.settings = res.settings;
    if (!silent || res.created || res.updated) toast('Synced from "' + src.tab + '": ' + res.created + ' added, ' + res.updated + ' updated');
    renderPage();
  }

  async function openEmployeeLink() {
    let tabsRes;
    try { tabsRes = await api('sheetTabs', { name: (S.settings.employeeSource || {}).tab || '' }); } catch (e) { return toast(e.message, true); }
    if (!tabsRes.tabs.length) return toast('The sheet has no other tabs to link. Add one in Google Sheets first.', true);
    const cur = S.settings.employeeSource || {};
    const cache = {};
    cache[tabsRes.name] = tabsRes.rows;

    const mappingHtml = (tab) => {
      const t = parseTab(cache[tab] || []);
      const labels = t.usedCols.map((j) => t.label(j));
      const keep = cur.tab === tab ? cur.map || {} : {};
      return '<p class="small muted" style="margin:0 0 12px">' + t.records.length + ' rows found in "' + esc(tab) + '". Choose which column holds each detail.</p><div class="form-grid">' +
        EMP_FIELDS.map((f) => {
          const guess = keep[f[0]] || labels.find((l) => f[2].test(l) && !(f[0] === 'name' && /mail/i.test(l))) || '';
          return '<label class="field">' + esc(f[1]) + (f[0] === 'name' ? ' <span class="req">*</span>' : '') + '<select class="input" name="m_' + f[0] + '"><option value="">— not in sheet —</option>' +
            labels.map((l) => '<option' + (l === guess ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>';
        }).join('') + '</div>';
    };

    const form = openModal('Link employees to a sheet tab', '<label class="field">Sheet tab<select class="input" name="tab">' +
      tabsRes.tabs.map((t) => '<option' + (t === tabsRes.name ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select></label>' +
      '<div id="emp-map" style="margin-top:16px">' + mappingHtml(tabsRes.name) + '</div>' +
      '<p class="small muted">Employees are matched by email, then mobile, then name. Blank cells never erase details already in the app. Salary, advances and expenses stay in the app.</p>', {
      wide: true,
      submit: 'Link & sync',
      foot: (cur.tab ? '<button type="button" class="btn danger" data-act="emp-unlink" style="margin-right:auto">Unlink</button>' : '') +
        '<button type="button" class="btn" data-act="modal-close">Cancel</button><button type="submit" class="btn primary">Link &amp; sync</button>',
      onSubmit: async (f) => {
        const map = {};
        EMP_FIELDS.forEach((x) => { if (f.elements['m_' + x[0]].value) map[x[0]] = f.elements['m_' + x[0]].value; });
        if (!map.name) throw new Error('Choose which column has the employee name');
        const r = await api('saveSettings', { settings: { employeeSource: { tab: f.tab.value, map: map } } });
        S.settings = r.settings;
        await syncEmployees(false);
      },
    });
    form.tab.addEventListener('change', async () => {
      const tab = form.tab.value;
      $('#emp-map').innerHTML = '<div class="loading" style="min-height:120px"><div class="spinner"></div></div>';
      try {
        if (!cache[tab]) cache[tab] = (await api('sheetTabs', { name: tab })).rows;
        $('#emp-map').innerHTML = mappingHtml(tab);
      } catch (e) { $('#emp-map').innerHTML = '<div class="form-error">' + esc(e.message) + '</div>'; }
    });
  }

  async function unlinkEmployees() {
    if (!confirm('Stop syncing employees from the sheet? Employees already added stay in the app.')) return;
    try {
      const r = await api('saveSettings', { settings: { employeeSource: null } });
      S.settings = r.settings;
      closeModal();
      toast('Sheet unlinked');
      renderPage();
    } catch (e) { toast(e.message, true); }
  }

  // ---------------------------------------------------------------------------
  // Estimates — same document as the old estimate page, saved in the sheet.
  // Version 1 is the original; every update is saved as a new version.
  // ---------------------------------------------------------------------------
  const EST_DEFAULT = {"sections":[{"title":"KITCHEN RENNOVATION","items":[{"name":"Kitchen:- Counter Top - Supply and installation of kitchen counter top with Natural Granite slab or alternative as specified, including required adhesive, cutting, edge finishing, transportation and installation labour. Base specification as per the agreed kitchen scope and approved design.","area":"60","unit":"Sft","amount":""},{"name":"Kitchen:- Hardware & Basic Fitment - Supply and installation of all required kitchen hardware and basic fitments, including soft-close hinges/channels, drawer channels, bottle pull-out, handles and other necessary hardware/accessories required for proper functioning of the modular kitchen units. Hardware to be selected and finalised as per the approved kitchen layout and design.","area":"LM","unit":"LM","amount":""},{"name":"Kitchen:- Cabinet's(lower cabinet, upper head cabinet, loft area and tall unit + Utility + Washing area cabinet in balcony area)","area":"122","unit":"Sft","amount":""},{"name":"Kitchen Dado Area:- Counter back splash area tile","area":"50","unit":"Sft","amount":""},{"name":"Breakfast Counter - Design, fabrication and installation of a customised breakfast counter as per the approved kitchen layout, including counter slab, supporting structure/carcass, required storage (if applicable), edge finishing, hardware, and complete installation labour. Final size, material, finish and detailing to be as per approved design and site measurements.","area":"LM","unit":"LM","amount":""},{"name":"Balcony Covering with Powder-Coated Aluminium & 6mm Glass - Supply and installation of balcony covering using powder-coated aluminium framing with 6mm glass, including required aluminium sections, glass panels, channels, fittings, fasteners, sealant and complete installation labour. The structure shall be properly aligned, levelled and","area":"LM","unit":"LM","amount":""}]},{"title":"LIVING ROOM + BALCONY AREA","items":[{"name":"Puja Unit - Design, fabrication and installation of a customised wooden Puja unit as per the approved design, including required storage, back panel, decorative elements, lighting provisions, hardware and final finishing. The unit shall be executed as per the approved layout and site measurements, with the final material and finish mutually agreed during design finalisation.","area":"LM","unit":"LM","amount":""},{"name":"TV Unit for Living Area - Design, fabrication and installation of a customised TV unit for the living area, including TV back panel, lower storage cabinets/drawers, required open or closed storage, hardware, channels, handles, edge finishing and complete installation labour. The unit shall be designed as per the approved living room layout, site measurements and overall interior design theme.","area":"81","unit":"Sft","amount":""},{"name":"Crockery Unit for Living Area - Design, fabrication and installation of a customised crockery/display unit for the living and dining area, including suitable storage cabinets, drawers, open display niches/shelves, shutters, required hardware and complete finishing. The size, internal storage configuration, material, laminate/finish and detailing shall be finalised as per the approved design and site measurements.","area":"81","unit":"Sft","amount":""},{"name":"Balcony covering with UPVC - Design, supply and installation of UPVC sliding/fixed frame system with toughened glass panels (5mm–6mm) for living balcony. Scope includes UPVC profiles (colour as per Owner's approval), multi point locking hardware, smooth rollers, silicone weather-sealing, mosquito mesh track, removal of existing glazing, and complete labour. System to be weather-tight and operationally smooth. Manufacturer's warranty + 12-month workmanship liability included.","area":"218","unit":"Sft","amount":""}]},{"title":"MASTER BEDROOM + BATHROOM + BALCONY","items":[{"name":"Bed back wall design + T.V. Panel - Design, fabrication and installation of customised bed back wall with integrated T.V. panel, including MDF/ply base, wallpaper/louver/panel finishes as per approved design, concealed wiring provisions for TV and accessories, decorative trim/mouldings, backlighting/cove light provisions, edge finishing, necessary hardware and complete installation labour. The unit shall be designed to create a cohesive feature wall behind the bed with a dedicated recessed/flush-mounted TV panel, as per site measurements and Owner's finalised design. 12-month workmanship warranty included.","area":"LM","unit":"LM","amount":""},{"name":"Walking closet - Design, fabrication and installation of a walk-in wardrobe configuration, including full-height wardrobes with internal partitions, shelves, hanging rods, loft storage, drawer units, soft-close hardware, internal lighting provisions, back panels, edge finishing, complete installation labour, and camouflage/concealed door finish where applicable. The layout and internal storage configuration shall be detailed and approved by the Owner before fabrication, with provisions for both hanging and folded storage as per site measurements. 12-month workmanship warranty + 10-year wooden & hardware service included.","area":"LM","unit":"LM","amount":""},{"name":"Full bathroom renovation (Master bedroom bathroom only) - Complete demolition, removal and disposal of existing tiles, sanitaryware, CP fittings, plumbing lines and old fixtures. Scope includes full wall and floor waterproofing (Dr. Fixit/Sika system with 48-hr ponding test), new vitrified tile flooring (2'x2') and wall tiling (2'x4'), 10mm toughened glass shower partition, Jaquar mid range sanitaryware and CP fittings (wall-mounted WC, cistern, overhead shower, diverter with handle+tap, basin, basin tap, health faucet, bottle trap - 3 sets), storage unit above WC, exhaust fan installation, geyser shifting into shaft, and complete plumbing. All materials and labour are included in this line item. Final tile, CP and sanitaryware selections to be approved in writing by the Owner before ordering 12-month workmanship + manufacturer warranties passed through at handover.","area":"LM","unit":"LM","amount":""},{"name":"Balcony vertical garden - Design, supply and installation of a vertical garden system on the designated master balcony wall, including modular planter panels/pockets or trellis framework, drip irrigation/drainage layer, growing medium, and selected live/artificial plantation as per Owner's final choice. Final layout, planter type and plantation selection to be approved in writing by the Owner before execution. 12-month workmanship warranty included.","area":"LM","unit":"LM","amount":""}]},{"title":"KIDS BEDROOM","items":[{"name":"Customised Bed with Study Table & Bed Back Wall Design - Kids Room - Design, fabrication and installation of a customised kids-room bed integrated with a study table and required storage, along with a customised bed back wall design. The scope includes bed structure, study table, overhead/side storage as required, back panel, decorative elements, required hardware and complete finishing. The design, dimensions, material, laminate/finish and storage configuration shall be finalised as per the approved layout and site measurements","area":"114","unit":"Sft","amount":""},{"name":"Wardrobe - Design, fabrication and installation of a customised wardrobe unit as per the approved layout, including HDHMR/Ply carcass, laminate finish (outer) and inner mica finish, soft-close hinges and channels, hanging rods, shelves, drawers, loft storage, concealed handles or pull profiles, edge banding, back panels, complete installation labour, and internal lighting provisions where required. The unit shall be designed to maximise storage as per site measurements and the Owner's storage requirements. Final design, internal configuration, material and finish to be approved in writing by the Owner before fabrication. 12 month workmanship + 10 year wooden & hardware service included","area":"42","unit":"Sft","amount":""},{"name":"Complete Bathroom Renovation - Kids Room Complete renovation of bathroom, including demolition/removal of existing finishes, new floor and wall tiles, waterproofing, sanitaryware, CP fittings, shower, basin, WC, required plumbing and installation labour, with all necessary bathroom fitments. jaguar (medium range)","area":"1","unit":"No","amount":""}]},{"title":"GUEST BEDROOM","items":[{"name":"Bay Window with Storage & Sitting + Bed Back Wall Design - Guest Room - Design, fabrication and installation of a customised bay window sealing unit with integrated sitting, comfortable sitting provision, storage cabinets/drawers below, required hardware and complete finishing. The scope also includes a customised bed back wall design with decorative panels/wall treatment as per the approved interior theme. Final dimensions, material, storage arrangement, upholstery and finishes shall be as per the approved design and site measurements.","area":"90","unit":"Sft","amount":""},{"name":"Wardrobe - Design, fabrication and installation of a customised wardrobe unit as per the approved layout, including HDHMR/Ply carcass, laminate finish (outer) and inner mica finish, soft-close hinges and channels, hanging rods, shelves, drawers, loft storage, with specified handles, edge banding, back panels, complete installation labour, and internal lighting provisions where required. The unit shall be designed to maximise storage as per site measurements and the Owner's storage requirements. Final design, internal configuration, material and finish to be approved in writing by the Owner before fabrication. 12 month workmanship + 10 year wooden & hardware service included.","area":"40","unit":"Sft","amount":""},{"name":"Common Bathroom - Complete renovation bathroom, including demolition/removal of existing finishes, new floor and wall tiles, waterproofing, sanitaryware, CP fittings, shower, basin, WC, required plumbing and installation labour, with all necessary bathroom fitments.","area":"LM","unit":"LM","amount":""}]},{"title":"ENTRY WAY","items":[{"name":"Entry way shoe rack - Design, fabrication and installation of a covered shoe rack unit outside the flat entrance door, including ply/HDHMR carcass with laminate finish, ventilated shutters, soft-close hardware, shelves angled for easy access, back panel, edge finishing, and complete installation labour. The unit will be designed to maximise shoe storage while complementing the entrance aesthetics, as per site measurements and the Owner's approved design. Final size, design, material and finish to be approved in writing by the Owner before fabrication. 12-month workmanship + 10 year wooden & hardware service included.","area":"LM","unit":"LM","amount":""},{"name":"Key Hanging Unit for Entry Area - Design, fabrication and installation of a customised key hanging unit at the entry area, including a decorative back panel, key hooks/holders, small storage compartment/shelf and required hardware. The unit shall be designed to provide convenient key storage while complementing the overall entrance décor, with material, finish, size and detailing as per the approved design and site measurements","area":"LM","unit":"LM","amount":""}]},{"title":"ELECTRICAL","items":[{"name":"Whole house electrical will be done, which include's wall and ceiling electrical wiring of all 3 bedrooms, 1 bathroom's, 3 balcony's, living room, kitchen and utility area & entry way area and wherever it is required.","area":"1500","unit":"Sft","amount":""},{"name":"Whole house switch boards will be done, which include's wall and ceiling electrical of all 3 bedrooms, 1 bathroom's, 3 balcony's, living room, kitchen and utility area & entry way area and wherever it is required.","area":"1500","unit":"Sft","amount":""},{"name":"Whole house lighting with will have ceiling lights, wall lights and pannel lights if needed will be done, which include's wall and ceiling electrical of all 3 bedroom's, 1 bathroom's, 3 balcony's, living room, kitchen and utility area & entry way area and wherever it is required. Excluding decorative lights and cendialiars","area":"1500","unit":"Sft","amount":""}]},{"title":"PAINT AND WALLPAPER","items":[{"name":"Royal paint's - Surface preparation and application of Asian Royale / Royale Luxury Emulsion or equivalent premium paint system on all internal walls and ceilings (house-wide), including primer coat (1 coat) and two top coats of Royal paint, with putty/filler application, sanding, surface smoothing, edge culling, masking, and complete labour. Scope includes all internal walls and ceiling areas as per site measurements (measured at actuals, capped at ±5% of BOQ quantity). Final shade selection to be approved in writing by the Owner before application, with sample patch approved on site. 12-month workmanship included.","area":"LM","unit":"LM","amount":""}]},{"title":"DOOR'S","items":[{"name":"Main S.S door - main stainless steel door with rust-proof for entrance made from premium SS steel finishes, with specified modern style, robust security with heavy-duty locks.","area":"LM","unit":"LM","amount":""}]},{"title":"GYPROC FALSE CEILING","items":[{"name":"GYPROC FALSE CEILING - Design, fabrication and installation of Cyproc false ceiling throughout the entire house, covering 3 bedrooms, 3 balconies, living room, dining area, kitchen and utility area. Scope includes Gypsum boards with side coves, recessed/profile light provisions, GI channel framework, edge detailing, and complete installation labour Final ceiling design, layout and lighting recess positions to be approved in writing by the Owner before execution. 12-month workmanship warranty included.","area":"LM","unit":"LM","amount":""}]},{"title":"OTHER WORK","items":[{"name":"All Door Laminate Change with Locks & Hardware - Replacement of laminate/finish on all existing doors, including necessary preparation, new laminate application, replacement/provision of required locks, handles and associated door hardware. 6 Nos. doors @ 12,500 per door","area":"6","unit":"Nos","amount":""},{"name":"Floor Tile Change - Living Room, Kitchen & Kitchen Balcony - Removal of existing flooring and supply & installation of new floor tiles in the living room, kitchen and kitchen balcony areas, including necessary laying labour and associated work","area":"600","unit":"Sft","amount":""},{"name":"AC Pipe Installation - Complete AC piping work including required refrigerant/copper piping, drainage arrangement, necessary material, accessories and labour for installation.","area":"52","unit":"Rmt","amount":""}]}],"specs":[{"cat":"Electrical","detail":"Wires and cables: Polycab, Havells, Finolex, KEI\nLights and Panel lights and Cove lights: Polycab and Havells\nSwitch and socket: Havells, Crabtree, Cona"},{"cat":"Wooden Work","detail":"HDHMR board / ply brand: Century, Actiontesa"},{"cat":"Hardware","detail":"Kitchen hardware and fitmate: Hettich, Ozone, Samsung Irex"},{"cat":"UPVC Window","detail":"Cora, simta, prominance"},{"cat":"Door Lock and Hardware","detail":"Jolly or Dorset"},{"cat":"Paint","detail":"Asian, ICI Dulux"},{"cat":"Tiles for Floor and Bathroom","detail":"Kajaria, Nitco, Somany"},{"cat":"False Ceiling","detail":"Saint-Gobain Gyproc"},{"cat":"AC Copper Piping","detail":"TATA, Malaysia Copper Pipes"}],"terms":[{"label":"A","text":"Ref to Project contract file (if any)."},{"label":"B","text":"GST 18% as per government norms Extra. (Inclusive as per contract)"},{"label":"C","text":"The final cost could vary depending on your location, specific material choice and complexity of the installation."},{"label":"D","text":"Design Authority – Designer proposes; Owner holds FINAL design and finalisation authority on all items. No fabrication/ordering before Owner's written approval."},{"label":"E","text":"Warranty – 12-month workmanship/defect liability + 10-year wooden & hardware service + manufacturer warranties passed through at handover."},{"label":"F","text":"Timeline – Total 120 days from DAY 1 of Execution, Work delivery by Day 120 (Subject to normal condition); snag closure and key handover by Day 120. Delay deduction (tolerance 10%): 0.5% per week, capped at 5%."},{"label":"G","text":"Refund Policy – No Refund shall be entertained while stoppage of work by Client or any authority."},{"label":"H","text":"Location & Execution – Service area: Gurugram, Noida, Delhi, Ghaziabad. Subject to builder/maintenance fit-out approval wherever required (Designer to obtain)."},{"label":"I","text":"Any design changes after work starts may incur additional charges."},{"label":"J","text":"Customer must provide electricity and confirm all electrical/lighting points before installation."},{"label":"K","text":"Malwa disposal, and other miscellaneous charges are extra unless specifically mentioned."},{"label":"L","text":"The company is not liable for delays or issues arising from site conditions or customer-side requirements."}]};
  const EST_STATUS = ['Draft', 'For approval', 'Sent', 'Approved', 'Rejected'];
  const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii', 'xiii', 'xiv', 'xv', 'xvi', 'xvii', 'xviii', 'xix', 'xx'];
  const FIREBASE_OLD = {
    apiKey: 'AIzaSyAzY9Sv9Q65ebYibN3jIN2NhPJTJEWbHR8', authDomain: 'urbane-living-official.firebaseapp.com', projectId: 'urbane-living-official',
    storageBucket: 'urbane-living-official.firebasestorage.app', messagingSenderId: '777138287080', appId: '1:777138287080:web:8483bbed0858a809f5f45d',
  };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const myEmail = () => String(S.user.email).toLowerCase();
  const estItemsTotal = (items) => items.reduce((a, i) => a + (parseFloat(i.amount) || 0), 0);
  const estGrand = (e) => e.sections.reduce((a, s) => a + estItemsTotal(s.items), 0);
  const estMoney = (n) => (n > 0 ? '₹' + n.toLocaleString('en-IN') : '');

  function estVersions(no) {
    return (S.estimates || []).filter((x) => x.estimateNo === no).sort((a, b) => a.version - b.version);
  }
  function estOwner(no) {
    const v = estVersions(no)[0];
    return v ? String(v.createdBy).toLowerCase() : '';
  }
  const canEditEst = (no) => isAdmin() || !no || estOwner(no) === myEmail();
  function estLatestList() {
    const by = {};
    (S.estimates || []).forEach((r) => { if (!by[r.estimateNo] || r.version > by[r.estimateNo].version) by[r.estimateNo] = r; });
    return Object.keys(by).map((k) => Object.assign({ versions: estVersions(k).length }, by[k]));
  }
  function blankEstimate() {
    const t = (S.settings && S.settings.estimateTemplate) || EST_DEFAULT;
    return {
      id: '', estimateNo: '', version: 0, status: 'Draft', clientId: '', estimateDate: today(), createdBy: S.user.email,
      client: { name: '', phone: '', address: '' }, sections: clone(t.sections), specs: clone(t.specs), terms: clone(t.terms),
      logs: [], editing: false, newLogs: [], dirty: false, tempNo: tmpEstimateNo(),
    };
  }
  function estFromRecord(r) {
    const d = r.data || {};
    return {
      id: r.id, estimateNo: r.estimateNo, version: r.version, isOriginal: r.isOriginal, status: r.status || 'Draft', clientId: r.clientId,
      estimateDate: r.estimateDate, createdBy: r.createdBy, updatedBy: r.updatedBy, updatedAt: r.updatedAt,
      client: { name: r.clientName, phone: r.clientPhone, address: r.clientAddress },
      sections: d.sections || [], specs: d.specs || [], terms: d.terms || [], logs: r.logs || [], editing: false, newLogs: [], dirty: false,
    };
  }

  const fmtEstDate = (d) => (d ? d.slice(8, 10) + '-' + d.slice(5, 7) + '-' + d.slice(0, 4) : '');
  function tmpEstimateNo() {
    const d = new Date();
    return ((S.settings.company && S.settings.company.estimatePrefix) || 'RFIUL') + pad(d.getMonth() + 1) + pad(d.getDate()) + Date.now().toString().slice(-3) + String(Math.floor(Math.random() * 90 + 10));
  }

  function viewEstimates(id) {
    if (id === 'new') { S.est = blankEstimate(); location.replace('#/estimates'); }
    else if (id) {
      if (S.est && S.est.id === id) return estPage();
      if (S.estError) return '<div class="empty">' + esc(S.estError) + '</div>';
      return '<div class="loading" style="min-height:300px"><div class="spinner"></div><div>Loading…</div></div>';
    }
    if (!S.est) S.est = blankEstimate();
    return estPage();
  }
  viewEstimates.after = function () {
    const id = route().id;
    if (id && id !== 'new' && (!S.est || S.est.id !== id) && S.estLoading !== id && !S.estError) {
      S.estLoading = id;
      api('estimateGet', { id: id }).then((r) => {
        S.est = estFromRecord(r.record);
        S.estLoading = null;
        toast('Loaded: ' + r.record.estimateNo + ' | Click Edit to modify');
        if (route().id === id) renderPage();
      }).catch((e) => { S.estLoading = null; S.estError = e.message; renderPage(); });
    }
  };

  const abtn = (act, label, cls, attrs) => '<button type="button" class="abtn ' + (cls || '') + '" data-act="' + act + '"' + (attrs || '') + '>' + label + '</button>';

  function estPage() {
    const e = S.est;
    const editing = e.editing && !S.estPrint;
    const editable = canEditEst(e.estimateNo);
    let h = '<div class="est-page">';
    h += '<div class="est-bar no-print"><div class="sp">';
    if (!editing) h += editable ? abtn('est-edit', icon('edit') + 'Edit Estimate', 'primary') : '';
    else h += abtn('est-save', icon('pay') + 'Update Estimate', 'orange', ' data-mode="update"') + abtn('est-canceledit', 'Cancel Edit');
    h += abtn('est-save', icon('pay') + 'Save New Estimate', 'primary', ' data-mode="new"') + abtn('est-blank', icon('estimate') + 'New Blank Estimate');
    if (editing) h += abtn('est-op', icon('plus') + 'Add Section', 'green', ' data-op="secAdd"');
    h += abtn('est-saved', icon('menu') + 'View Saved');
    h += '</div><div class="sp"><span class="atag">' + esc(S.user.email) + '</span>' + abtn('est-print', icon('download') + 'Download PDF', 'primary') + abtn('logout', 'Logout') + '</div></div>';
    if (!editing) {
      h += '<div class="est-note no-print">🔒 View Mode locked. Click <b>Edit</b> to edit. To create estimate for new client: Click <b>New Blank Estimate</b>. Original stays in All Saved, Updates go to Updated History.' +
        (!editable ? ' <i>(Only ' + esc(userName(estOwner(e.estimateNo))) + ' or an Admin can edit this one — use Save New Estimate to make your own copy.)</i>' : '') + '</div>';
    }
    const extras = [];
    if (e.id && (editable || canWrite() || S.approver)) extras.push('Status <select class="ainput" style="width:auto;height:26px;padding:0 6px" data-act-change="est-status">' + EST_STATUS.filter((x) => S.approver || !['Approved', 'Rejected'].includes(x) || x === e.status).map((x) => '<option' + (x === e.status ? ' selected' : '') + '>' + x + '</option>').join('') + '</select>');
    if (e.id && canWrite()) extras.push(e.clientId && byId('Clients', e.clientId) ? '<a href="#/clients/' + encodeURIComponent(e.clientId) + '">Open client</a>' : '<a href="#" data-act="est-client">Create client from this estimate</a>');
    if (isAdmin() && !editing) extras.push('<a href="#" data-act="est-template">Use as default for new estimates</a>');
    if (e.id) extras.push('<a href="#" data-act="est-files">📎 Files / approved design' + (S.docs['e:' + e.estimateNo] ? ' (' + S.docs['e:' + e.estimateNo].length + ')' : '') + '</a>');
    if (e.id && canWrite() && !(e.clientId && byId('Clients', e.clientId))) extras.push('<a href="#" data-act="est-link">Link to existing client</a>');
    if (isAdmin()) extras.push('<a href="#" data-act="est-firebase">Import old estimates</a>');
    if (extras.length) h += '<div class="est-extras no-print">' + extras.join('<span class="dot">·</span>') + '</div>';
    h += estDocHtml(e, editing);
    return h + '</div>';
  }

  function estField(path, value, opts) {
    opts = opts || {};
    if (opts.area) return '<textarea class="ainput" data-ep="' + path + '" rows="' + (opts.rows || 2) + '"' + (opts.ph ? ' placeholder="' + esc(opts.ph) + '"' : '') + (opts.style ? ' style="' + opts.style + '"' : '') + '>' + esc(value) + '</textarea>';
    return '<input class="ainput" data-ep="' + path + '" value="' + esc(value) + '"' + (opts.ph ? ' placeholder="' + esc(opts.ph) + '"' : '') + (opts.style ? ' style="' + opts.style + '"' : '') + '>';
  }
  const estBtn = (op, label, s, i, cls, disabled) => '<button type="button" class="abtn sm ' + (cls || '') + '" data-act="est-op" data-op="' + op + '"' + (s !== undefined ? ' data-s="' + s + '"' : '') + (i !== undefined ? ' data-i="' + i + '"' : '') + (disabled ? ' disabled' : '') + '>' + label + '</button>';
  const autoRows = (t) => Math.min(10, Math.max(1, Math.ceil(String(t || '').length / 75)));

  function estDocHtml(e, editing) {
    const c = S.settings.company || {};
    const grand = estGrand(e);
    const B = 'border:1px solid #000';
    let h = '<div class="est-wrap"><div class="est-doc">';
    h += '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px"><div><img src="' + esc(logoUrl(true)) + '" alt="Urbane Living" style="height:65px;max-width:210px;object-fit:contain"></div>' +
      '<div style="text-align:right"><h1 style="margin:0;font-size:28px;color:#333;font-weight:700">ESTIMATE</h1><div style="margin-top:5px">' +
      '<div style="color:#c00000;font-size:16px;font-weight:600">' + esc(c.website || 'urbaneliving.in') + '</div>' +
      '<div style="font-size:15px;margin-top:3px">' + esc(c.address || '') + '</div>' +
      '<div style="font-size:15px;margin-top:2px"><strong>Service Area:</strong> ' + esc(c.serviceArea || '') + '</div></div></div></div>';
    h += '<div style="margin-bottom:0;font-size:14px"><strong>GST No:</strong> ' + esc(c.gstNo || '') + '</div>';
    h += '<div style="display:flex;justify-content:space-between;margin-bottom:18px;gap:20px;margin-top:10px"><div style="flex:1"><p style="font-weight:700;margin:0 0 4px;font-size:14px">Bill To</p>' +
      (editing ? estField('client.name', e.client.name, { ph: 'Client Name' }) + estField('client.address', e.client.address, { ph: 'Address', style: 'margin-top:4px' })
        : '<div style="font-weight:600">' + (esc(e.client.name) || '&nbsp;') + '</div><div>' + (esc(e.client.address) || '&nbsp;') + '</div>') + '</div>' +
      '<div style="text-align:right;font-size:14px;min-width:230px;line-height:1.5"><div><strong>Estimate No:</strong> ' + esc(e.estimateNo || e.tempNo) + '</div>' +
      '<div><strong>Estimate Date:</strong> ' + esc(fmtEstDate(e.estimateDate)) + '<br> <span style="font-size:10px;color:#c00000">(Valid for ' + esc(c.estimateValidDays || 14) + ' days)</span></div>' +
      '<div style="font-weight:700;margin-top:3px">Grand Total (INR):- <span id="est-grand">' + (grand > 0 ? estMoney(grand) : 'As Actual') + '</span></div></div></div>';

    h += '<div class="mobile-scroll"><table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:10px"><thead><tr style="background:#f2f2f2">' +
      '<th style="padding:8px;' + B + ';width:35px">Sn</th><th style="padding:8px;' + B + '">Product/Service</th><th style="padding:8px;' + B + ';width:85px">Area</th><th style="padding:8px;' + B + ';width:75px">Qnt/unit</th><th style="padding:8px;' + B + ';width:120px">Total</th></tr></thead><tbody>';
    e.sections.forEach((sec, s) => {
      h += '<tr style="background:#e9e9e9;font-weight:bold"><td style="padding:6px 8px;' + B + ';text-align:center">' + (s + 1) + '</td><td colspan="4" style="padding:6px 8px;' + B + '"><div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap">' +
        (editing ? estField('sections.' + s + '.title', sec.title, { style: 'font-weight:bold;width:55%' }) +
          '<span class="sp">' + estBtn('secUp', '↑', s, undefined, '', s === 0) + estBtn('secDown', '↓', s, undefined, '', s === e.sections.length - 1) + estBtn('secAdd', '+ Add Sec', s, undefined, 'green') + estBtn('itemAdd', '+ Add Item', s, undefined, 'dashed') + estBtn('secDel', icon('trash') + ' Del Sec', s, undefined, 'danger') + '</span>'
          : '<span>' + esc(sec.title) + '</span>') + '</div></td></tr>';
      sec.items.forEach((it, i) => {
        h += '<tr><td style="padding:6px 8px;' + B + ';text-align:right;font-style:italic">' + (ROMAN[i] || i + 1) + '</td>' +
          '<td style="padding:6px 8px;' + B + '">' + (editing ? estField('sections.' + s + '.items.' + i + '.name', it.name, { area: true, rows: autoRows(it.name) }) : '<span style="white-space:pre-wrap">' + esc(it.name) + '</span>') + '</td>' +
          '<td style="padding:6px 8px;' + B + ';text-align:center">' + (editing ? estField('sections.' + s + '.items.' + i + '.area', it.area) : esc(it.area)) + '</td>' +
          '<td style="padding:6px 8px;' + B + ';text-align:center">' + (editing ? estField('sections.' + s + '.items.' + i + '.unit', it.unit) : esc(it.unit)) + '</td>' +
          '<td style="padding:6px 8px;' + B + ';text-align:right">' + (editing ? '<div style="display:flex;gap:4px;align-items:center">' + estField('sections.' + s + '.items.' + i + '.amount', it.amount, { ph: 'Amt' }) + estBtn('itemDel', icon('trash'), s, i, 'danger') + '</div>' : (it.amount ? '₹' + Number(it.amount).toLocaleString('en-IN') : '')) + '</td></tr>';
      });
      const st = estItemsTotal(sec.items);
      h += '<tr style="background:#f9f9f9;font-weight:bold"><td colspan="4" style="padding:6px 8px;' + B + ';text-align:right">Total</td><td style="padding:6px 8px;' + B + ';text-align:right"><span id="est-st-' + s + '">' + estMoney(st) + '</span></td></tr>';
    });
    h += '</tbody></table></div>';

    const band = (title, btn, bg) => '<div style="background:' + (bg || '#e9e9e9') + ';' + B + ';padding:6px 8px;font-weight:bold;font-size:13px;display:flex;justify-content:space-between;align-items:center"><span>' + title + '</span>' + (btn || '') + '</div>';
    h += '<div style="margin-top:20px">' + band('Material Specifications / Makes', editing ? estBtn('specAdd', '+ Add Spec') : '') +
      '<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:#f2f2f2"><th style="padding:6px 8px;' + B + ';width:30px">#</th><th style="padding:6px 8px;' + B + ';width:160px">Category</th><th style="padding:6px 8px;' + B + '">Details / Brand</th>' + (editing ? '<th style="padding:6px 8px;' + B + ';width:60px">Action</th>' : '') + '</tr></thead><tbody>' +
      e.specs.map((x, i) => '<tr><td style="padding:5px 8px;' + B + ';text-align:center">' + (i + 1) + '</td><td style="padding:5px 8px;' + B + ';font-weight:600">' + (editing ? estField('specs.' + i + '.cat', x.cat, { ph: 'Category' }) : esc(x.cat)) + '</td>' +
        '<td style="padding:5px 8px;' + B + ';white-space:pre-wrap">' + (editing ? estField('specs.' + i + '.detail', x.detail, { area: true, rows: autoRows(x.detail) + 1, ph: 'Brand / Details' }) : esc(x.detail)) + '</td>' +
        (editing ? '<td style="padding:5px 8px;' + B + ';text-align:center">' + estBtn('specDel', icon('trash'), i, undefined, 'danger') + '</td>' : '') + '</tr>').join('') + '</tbody></table></div>';

    h += '<div style="margin-top:20px">' + band('Basic Terms &amp; Conditions', editing ? estBtn('termAdd', '+ Add Term') : '') +
      '<table style="width:100%;border-collapse:collapse;font-size:12px"><tbody>' + e.terms.map((t, i) => '<tr><td style="padding:5px 8px;' + B + ';width:30px;text-align:center;font-weight:700">' + esc(t.label) + '</td><td style="padding:5px 8px;' + B + '">' +
        (editing ? '<div style="display:flex;gap:6px;align-items:flex-start">' + estField('terms.' + i + '.text', t.text, { area: true, rows: autoRows(t.text) }) + estBtn('termDel', icon('trash'), i, undefined, 'danger') + '</div>' : '<span style="white-space:pre-wrap">' + esc(t.text) + '</span>') + '</td></tr>').join('') + '</tbody></table></div>';

    h += '<div style="margin-top:20px">' + band('Bank Details:-', '', '#f9c78c') + '<table style="width:100%;border-collapse:collapse;font-size:12px"><tbody>' +
      '<tr><td style="padding:5px 8px;' + B + '">Name: <strong>' + esc(c.name || 'Urbane Living') + '</strong></td></tr>' +
      '<tr><td style="padding:5px 8px;' + B + '">Account no.: <strong>' + esc(c.bankAccount || '') + '</strong></td></tr>' +
      '<tr><td style="padding:5px 8px;' + B + '">IFSC Code: <strong>' + esc(c.bankIfsc || '') + '</strong></td></tr>' +
      '<tr><td style="padding:5px 8px;' + B + '">Bank Name: <strong>' + esc(c.bankName || '') + '</strong></td></tr></tbody></table></div>';
    return h + '</div></div>';
  }

  function savedListHtml() {
    const st = ui('estSaved');
    if (!st.tab) st.tab = 'all';
    const q = (st.q || '').toLowerCase();
    const all = (S.estimates || []).slice().sort((a, b) => String(b.createdAt || b.updatedAt).localeCompare(String(a.createdAt || a.updatedAt)));
    const originals = all.filter((r) => r.version === 1);
    const updated = all.filter((r) => r.version > 1);
    const list = (st.tab === 'all' ? originals : updated).filter((r) => String(r.clientName || '').toLowerCase().includes(q));
    const total = (r) => (num(r.grandTotal) > 0 ? '₹' + num(r.grandTotal).toLocaleString('en-IN') : 'As Actual');
    let h = '<div class="sp" style="margin-bottom:10px">' +
      abtn('est-saved-tab', 'All Saved - Original (' + originals.length + ')', st.tab === 'all' ? 'primary' : '', ' data-id="all"') +
      abtn('est-saved-tab', 'Updated History (' + updated.length + ')', st.tab === 'editable' ? 'primary' : '', ' data-id="editable"') +
      abtn('est-saved-refresh', 'Refresh') + abtn('est-blank', icon('estimate') + 'New Blank for New Client') + '</div>' +
      '<input class="ainput" id="saved-q" placeholder="' + (st.tab === 'all' ? 'Search by Client Name' : 'Search Updated by Client Name') + '" value="' + esc(st.q || '') + '" style="margin-bottom:10px">';
    if (!list.length) return h + '<div class="empty">' + (st.tab === 'all' ? 'No original estimates - Save one!' : 'No updated estimates yet') + '</div>';
    h += '<div class="alist">' + list.map((r) => '<div class="alist-item"><div style="min-width:0"><div class="t">' +
      (st.tab === 'all' ? esc(r.estimateNo) + ' - ' + esc(r.clientName || 'Unnamed') + ' (' + esc(fmtEstDate(r.estimateDate)) + ')' : esc(r.estimateNo) + ' - V' + (r.version - 1) + ' - ' + esc(r.clientName)) + '</div>' +
      '<div class="d">' + (st.tab === 'all' ? 'Client: ' + esc(r.clientName) + ' | Total: ' + total(r) + ' | By: ' + esc(r.createdBy) + ' | ORIGINAL' : 'Updated: ' + esc(fmtStamp(r.updatedAt)) + ' by ' + esc(r.updatedBy) + ' | Total: ' + total(r)) +
      (r.status && r.status !== 'Draft' ? ' | ' + esc(r.status) : '') + '</div></div><div class="sp">' +
      abtn('est-saved-open', st.tab === 'all' ? 'Open &amp; Edit' : 'Open', 'primary sm', ' data-id="' + esc(r.id) + '"') +
      (canEditEst(r.estimateNo) ? abtn('est-saved-del', 'Delete', 'danger sm', ' data-id="' + esc(r.id) + '"') : '') + '</div></div>').join('') + '</div>';
    return h;
  }
  function openSaved() {
    openModal('Saved Estimates', '<div id="saved-body">' + savedListHtml() + '</div>', { wide: true, foot: '' });
    $('.modal-foot') && $('.modal-foot').remove();
    bindSavedSearch();
  }
  function refreshSaved() {
    const b = $('#saved-body');
    if (!b) return;
    b.innerHTML = savedListHtml();
    bindSavedSearch();
  }
  function bindSavedSearch() {
    const q = $('#saved-q');
    if (!q) return;
    q.addEventListener('input', () => {
      ui('estSaved').q = q.value;
      const pos = q.selectionStart;
      refreshSaved();
      const n = $('#saved-q');
      n.focus();
      try { n.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    });
  }
  function newBlankEstimate() {
    if (!confirm('Create New Blank Estimate?\n\nCurrent data will be cleared and new Estimate No generated. Unsaved changes will be lost.')) return;
    closeModal();
    S.est = blankEstimate();
    if (route().id) location.hash = '#/estimates'; else renderPage();
    toast('New blank estimate ready: ' + S.est.tempNo + ' - Now enter new client details');
  }

  function estSetPath(obj, path, value) {
    const parts = path.split('.');
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = value;
  }

  function estOnInput(el) {
    const e = S.est;
    if (!e || !e.editing) return;
    estSetPath(e, el.dataset.ep, el.value);
    e.dirty = true;
    const m = el.dataset.ep.match(/^sections\.(\d+)\.items\.\d+\.amount$/);
    if (m) {
      const s = Number(m[1]);
      const st = $('#est-st-' + s);
      if (st) st.textContent = estMoney(estItemsTotal(e.sections[s].items));
      const g = $('#est-grand');
      const grand = estGrand(e);
      if (g) g.textContent = grand > 0 ? estMoney(grand) : 'As Actual';
    }
  }

  function estOp(op, s, i) {
    const e = S.est;
    if (!e || !e.editing) return;
    const L = (msg) => e.newLogs.push(msg);
    const sec = e.sections[s];
    switch (op) {
      case 'secAdd': e.sections.push({ title: 'NEW SECTION TITLE', items: [{ name: 'New item description', area: '0', unit: 'Sft', amount: '' }] }); L('Added a section'); break;
      case 'secDel': if (!confirm('Delete section "' + sec.title + '"?')) return; e.sections.splice(s, 1); L('Deleted section ' + sec.title); break;
      case 'secUp': if (s > 0) e.sections.splice(s - 1, 0, e.sections.splice(s, 1)[0]); break;
      case 'secDown': if (s < e.sections.length - 1) e.sections.splice(s + 1, 0, e.sections.splice(s, 1)[0]); break;
      case 'itemAdd': sec.items.push({ name: 'New item description', area: '0', unit: 'Sft', amount: '' }); L('Added an item in ' + sec.title); break;
      case 'itemDel': sec.items.splice(i, 1); L('Removed an item from ' + sec.title); break;
      case 'specAdd': e.specs.push({ cat: 'New category', detail: 'Specification details here' }); L('Added a spec'); break;
      case 'specDel': L('Deleted spec ' + e.specs[s].cat); e.specs.splice(s, 1); break;
      case 'termAdd': e.terms.push({ label: String.fromCharCode(65 + e.terms.length), text: 'New term details here' }); L('Added a term'); break;
      case 'termDel': e.terms.splice(s, 1); e.terms.forEach((t, k) => { t.label = String.fromCharCode(65 + k); }); L('Deleted a term'); break;
    }
    e.dirty = true;
    const y = window.scrollY;
    renderPage();
    window.scrollTo(0, y);
  }

  async function estSave(mode, btn) {
    const e = S.est;
    if (mode === 'update' && !e.id) mode = 'new';
    if (!String(e.client.name || '').trim()) return toast('Click Edit and enter the Client Name (Bill To) first', true);
    btn.disabled = true;
    try {
      const r = await api('estimateSave', {
        mode: mode,
        record: { estimateNo: e.estimateNo, estimateDate: e.estimateDate, client: e.client, data: { sections: e.sections, specs: e.specs, terms: e.terms }, newLogs: e.newLogs },
      });
      S.estimates = r.estimates;
      S.est = estFromRecord(r.record);
      toast(mode === 'new' ? 'Original ' + r.record.estimateNo + ' saved! All users can see now.' : 'Updated V' + (r.record.version - 1) + ' saved! All users can see history.');
      location.hash = '#/estimates/' + encodeURIComponent(r.record.id);
      renderPage();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  }

  function estPrint() {
    const e = S.est;
    const title = document.title;
    S.estPrint = true;
    renderPage();
    document.body.classList.add('print-estimate');
    document.title = 'Urbane_Living_Estimate_' + (e.estimateNo || 'draft') + '_' + String(e.client.name || '').replace(/[^\w]+/g, '_');
    const done = () => {
      document.body.classList.remove('print-estimate');
      document.title = title;
      S.estPrint = false;
      renderPage();
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    setTimeout(() => { window.print(); setTimeout(() => { if (S.estPrint) done(); }, 500); }, 120);
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      if ($('script[src="' + src + '"]')) return res();
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => rej(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  function openFirebaseImport() {
    openModal('Import estimates from the old estimate page', '<p style="margin-top:0">This copies every saved estimate (originals and updated versions, with their edit history) from the old Firebase estimate page into this dashboard. Nothing is deleted from Firebase, and estimates already copied are skipped, so it is safe to run again.</p>' +
      '<ol class="small" style="padding-left:18px;line-height:1.7"><li>One-time: in the <b>Firebase console → Authentication → Settings → Authorized domains</b>, add <code>' + esc(location.hostname) + '</code>.</li>' +
      '<li>Click <b>Sign in with Google &amp; import</b> and choose an email that could use the old estimate page.</li></ol><div id="fb-status" class="small muted"></div>', {
      submit: 'Sign in with Google & import',
      onSubmit: async () => {
        const status = $('#fb-status');
        const say = (m) => { if (status) status.textContent = m; };
        const v = '10.12.2';
        say('Loading Firebase…');
        await loadScript('https://www.gstatic.com/firebasejs/' + v + '/firebase-app-compat.js');
        await loadScript('https://www.gstatic.com/firebasejs/' + v + '/firebase-auth-compat.js');
        await loadScript('https://www.gstatic.com/firebasejs/' + v + '/firebase-firestore-compat.js');
        const fb = window.firebase;
        const app = fb.apps.find((a) => a.name === 'ulOldEstimates') || fb.initializeApp(FIREBASE_OLD, 'ulOldEstimates');
        say('Waiting for Google sign-in…');
        await app.auth().signInWithPopup(new fb.auth.GoogleAuthProvider());
        say('Reading estimates…');
        const db = app.firestore();
        const [a, b] = await Promise.all([db.collection('ul_estimates_original').get(), db.collection('ul_estimates_updated').get()]);
        const recs = a.docs.map((d) => [d.data(), 1]).concat(b.docs.map((d) => [d.data(), (Number(d.data().version) || 1) + 1])).map(([x, ver]) => ({
          estimateNo: x.originalEstimateNo || x.estimateNo, version: ver, estimateDate: x.estimateDate, client: x.client || {},
          sections: x.sections || [], specs: x.specs || [], terms: x.terms || [], editLogs: x.editLogs || [],
          createdBy: x.createdBy, updatedBy: x.updatedBy || x.createdBy, updatedAt: x.updatedAt || '',
        }));
        let done = 0;
        for (let k = 0; k < recs.length; k += 25) {
          say('Saving ' + Math.min(k + 25, recs.length) + ' of ' + recs.length + '…');
          const r = await api('estimateImport', { records: recs.slice(k, k + 25) });
          done += r.imported;
          S.estimates = r.estimates;
        }
        await app.auth().signOut();
        toast(done + ' estimates imported (' + (recs.length - done) + ' were already here)');
        renderPage();
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Attendance — marked automatically when someone opens the dashboard from the
  // office network. The browser reports its public IP; the server checks it.
  // ---------------------------------------------------------------------------
  const ATT_STATUS = ['Present', 'Late', 'Half Day', 'Leave', 'Absent', 'Holiday'];
  const ATT_CODE = { Present: 'P', Late: 'L', 'Half Day': 'H', Leave: 'LV', Absent: 'A', Holiday: 'HO' };

  function v6Groups(ip) {
    if (ip.indexOf(':') < 0) return null;
    const parts = ip.split('::');
    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
    const fill = parts.length > 1 ? new Array(Math.max(0, 8 - head.length - tail.length)).fill('0') : [];
    return head.concat(fill, tail).map((g) => (g.replace(/^0+/, '') || '0').toLowerCase());
  }
  function ipAllowed(ip) {
    const a = S.settings.attendance || {};
    ip = String(ip || '').trim().toLowerCase();
    if (!ip) return false;
    return (a.ipPrefixes || []).some((p) => {
      p = String(p).trim().toLowerCase().replace(/\/\d+$/, '').replace(/[:.]+$/, '');
      if (!p) return false;
      if (p.indexOf(':') >= 0) {
        const ig = v6Groups(ip);
        const pg = p.split(':').map((g) => (g.replace(/^0+/, '') || '0'));
        return !!ig && pg.every((g, k) => ig[k] === g);
      }
      return ip === p || ip.indexOf(p + '.') === 0;
    });
  }
  const netPrefix = (ip) => (ip.indexOf(':') >= 0 ? v6Groups(ip).slice(0, 4).join(':') : ip);

  async function publicIps(force) {
    if (S.ips && !force && Date.now() - S.ips.at < 120000) return S.ips;
    const get = (u) => Promise.race([fetch(u).then((r) => r.json()).then((j) => j.ip), new Promise((res) => setTimeout(() => res(''), 6000))]).catch(() => '');
    const [a, b] = await Promise.all([get('https://api64.ipify.org?format=json'), get('https://api.ipify.org?format=json')]);
    const list = [a, b].filter(Boolean).filter((x, k, arr) => arr.indexOf(x) === k);
    S.ips = { at: Date.now(), list: list };
    return S.ips;
  }
  function getGeo() {
    return new Promise((res, rej) => {
      if (!navigator.geolocation) return rej(new Error('Location is not available on this device'));
      navigator.geolocation.getCurrentPosition((p) => res(p.coords), () => rej(new Error('Location permission was denied')), { enableHighAccuracy: true, timeout: 15000 });
    });
  }

  async function markAttendance(kind, useGeo, place, note) {
    const ips = await publicIps(true);
    const ip = ips.list.find(ipAllowed) || ips.list[0] || '';
    let lat = '';
    let lng = '';
    if (!ipAllowed(ip) && useGeo) { try { const g = await getGeo(); lat = g.latitude; lng = g.longitude; } catch (e) { if (!place) throw e; } }
    const r = await api('attendanceMark', { kind: kind, ip: ip, lat: lat, lng: lng, place: place || '', note: note || '' });
    S.attendanceToday = r.record;
    S.attRows = {};
    S.todayFetched = null;
    return r;
  }

  const PLACES = [['Office', '🏢 Office'], ['Site visit', '🏗️ Site visit'], ['Client meeting', '🤝 Client meeting'], ['Work from home', '🏠 Work from home'], ['Other', '📍 Other']];
  // Opened outside the office network: ask where the person is working from.
  function askPlace(kind) {
    const geoOn = !!((S.settings.attendance || {}).geo || {}).enabled;
    openModal('Where are you working from today?', '<p class="small muted" style="margin-top:0">You are not on the office network right now. Choose one to mark your attendance' + (kind === 'out' ? ' (check-out)' : '') + '.</p>' +
      '<div class="place-grid">' + PLACES.map((p, i) => '<label class="place-opt"><input type="radio" name="place" value="' + p[0] + '"' + (i === 0 ? '' : '') + '><span>' + p[1] + '</span></label>').join('') + '</div>' +
      '<label class="field" style="margin-top:12px">Note (optional)<input class="input" name="note" maxlength="200" placeholder="e.g. Mohit Ji site, Dwarka"></label>' +
      (isAdmin() ? '<p class="small muted" style="margin-bottom:0">Admin: choosing Office also saves this internet connection as the office network.</p>' : ''), {
      submit: 'Mark attendance',
      onSubmit: async (form) => {
        const place = (form.querySelector('input[name=place]:checked') || {}).value;
        if (!place) throw new Error('Choose where you are working from');
        if (place === 'Office' && isAdmin() && S.ips && S.ips.list.length) {
          try { const n = await api('attendanceAddNetwork', { ips: S.ips.list }); S.settings.attendance = n.attendance; } catch (e) { /* still mark below */ }
        }
        const r = await markAttendance(kind || (S.attendanceToday ? 'out' : 'in'), geoOn, place, form.note.value);
        toast(r.action === 'in' ? 'Attendance marked · ' + r.record.checkIn + ' · ' + place : r.action === 'out' ? 'Checked out · ' + r.record.checkOut : 'Already checked in');
        renderPage();
      },
    });
  }

  async function autoAttendance() {
    const a = S.settings && S.settings.attendance;
    if (!a || !a.autoMark || !S.user) return;
    try {
      const ips = await publicIps();
      if (!ips.list.some(ipAllowed)) {
        // once a day: ask where they are working from
        const k = 'ul-asked-' + S.user.email + '-' + today();
        let asked = false;
        try { asked = !!localStorage.getItem(k); localStorage.setItem(k, '1'); } catch (e) { /* ignore */ }
        if (!S.attendanceToday && !asked && !$('#modal-root .modal')) askPlace('in');
        return;
      }
      const r = await markAttendance(S.attendanceToday ? 'out' : 'in');
      if (r.action === 'in') toast('Attendance marked · ' + r.record.checkIn + (r.record.status === 'Late' ? ' (late)' : ''));
      if (route().page === 'attendance') renderPage();
    } catch (e) { /* not in office or offline — nothing to do */ }
  }

  function attHours(r) {
    if (!r || !r.checkIn || !r.checkOut) return 0;
    const t = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
    return Math.max(0, (t(r.checkOut) - t(r.checkIn)) / 60);
  }
  const fmtHours = (h) => (h ? Math.floor(h) + 'h ' + pad(Math.round((h % 1) * 60)) + 'm' : '');

  function viewAttendance() {
    const st = ui('attendance');
    if (!st.month) st.month = thisMonth();
    const team = isAdmin();
    const t = S.attendanceToday;
    const ips = S.ips;
    const inOffice = ips && ips.list.some(ipAllowed);
    const geoOn = S.settings.attendance && S.settings.attendance.geo && S.settings.attendance.geo.enabled;
    let h = pageHead('Attendance', 'Marked automatically when you open the dashboard from the office network', '');
    h += '<div class="card" style="margin-bottom:16px"><div class="card-body" style="display:flex;gap:16px;justify-content:space-between;align-items:center;flex-wrap:wrap">' +
      '<div style="display:flex;gap:14px;align-items:center">' + avatar(S.user, 52) + '<div><div style="font-weight:700;font-size:16px">' + esc(S.user.name) + ' <span class="muted small" style="font-weight:400">' + esc(S.user.designation || '') + '</span></div>' +
      '<div class="small muted">Today · ' + esc(fmtDate(today())) + '</div><div style="font-size:20px;font-weight:700;margin:4px 0">' +
      (t ? statusBadge(t.status) + ' In ' + esc(t.checkIn) + (t.checkOut ? ' · Out / last seen ' + esc(t.checkOut) : '') : 'Not marked yet') + '</div>' +
      '<div class="small ' + (t || inOffice ? 'pos' : 'muted') + '">' + (t && t.method ? '📍 ' + esc(t.method) + (t.notes ? ' — ' + esc(t.notes) : '') : ips ? (inOffice ? '✓ On office network' : 'Outside the office network — press Check in and choose where you are working from') : 'Checking your network…') + '</div></div></div>' +
      '<div class="page-actions">' + (!t ? '<button class="btn primary" data-act="att-mark" data-kind="in">Check in</button>' : '<button class="btn" data-act="att-mark" data-kind="out">Check out</button>') +
      (geoOn && !inOffice ? '<button class="btn" data-act="att-mark" data-kind="' + (t ? 'out' : 'in') + '" data-geo="1">Use my location</button>' : '') +
      '</div></div></div>';
    const pendingForMe = (S.leaves || []).filter((r) => r.canDecide).length;
    const leaveTab = ['leave', 'Leave', pendingForMe || undefined];
    if (team) h += tabs('attendance', [['me', 'My attendance'], leaveTab, ['today', 'Today'], ['team', 'Month']], 'me');
    else { if (st.tab !== 'leave') st.tab = 'me'; h += tabs('attendance', [['me', 'My attendance'], leaveTab], 'me'); }
    if (st.tab === 'leave') return h + leaveHtml();
    if (st.tab === 'today') st.month = thisMonth();
    if (st.tab !== 'today') h += '<div class="filters"><input class="input" type="month" data-filter="month" value="' + esc(st.month) + '" aria-label="Month">' + (st.tab === 'team' ? '<button class="btn sm" data-act="att-csv">' + icon('download') + 'Export</button>' : '') + '</div>';
    const rowsM = S.attRows && S.attRows[st.month];
    if (!rowsM) return h + '<div class="loading" style="min-height:160px"><div class="spinner"></div></div>';

    if (st.tab === 'today') {
      const td = today();
      const byEmail = {};
      rowsM.filter((r) => r.date === td).forEach((r) => { byEmail[r.email.toLowerCase()] = r; });
      const list = S.users.filter((u) => u.status === 'Active').map((u) => Object.assign({ id: u.id, u: u }, { r: byEmail[u.email.toLowerCase()] || null }));
      const present = list.filter((x) => x.r && ['Present', 'Late', 'Half Day'].includes(x.r.status));
      h += '<div class="kpis">' + kpi('In office today', present.length + ' / ' + list.length) + kpi('Late', String(list.filter((x) => x.r && x.r.status === 'Late').length)) +
        kpi('On leave', String(list.filter((x) => x.r && x.r.status === 'Leave').length)) + kpi('Not marked', String(list.filter((x) => !x.r).length), '', list.some((x) => !x.r) ? 'bad' : '') + '</div>';
      h += '<div class="card">' + dataTable('att-today', [
        { k: 'name', l: 'Name', primary: true, v: (x) => x.u.name, f: (x) => '<div style="display:flex;gap:10px;align-items:center">' + avatar(x.u, 34) + '<div><b>' + esc(x.u.name) + '</b><div class="cell-sub">' + esc(x.u.designation || x.u.role) + '</div></div></div>' },
        { k: 'status', l: 'Status', v: (x) => (x.r ? x.r.status : 'Not marked'), f: (x) => (x.r ? statusBadge(x.r.status) : '<span class="badge bad">Not marked</span>') },
        { k: 'in', l: 'In', v: (x) => (x.r ? x.r.checkIn : ''), f: (x) => esc(x.r ? x.r.checkIn : '') },
        { k: 'out', l: 'Out / last seen', v: (x) => (x.r ? x.r.checkOut : ''), f: (x) => esc(x.r ? x.r.checkOut : '') },
        { k: 'method', l: 'Working from', v: (x) => (x.r ? x.r.method : ''), f: (x) => (x.r ? esc(x.r.method) + (x.r.notes ? '<div class="cell-sub">' + esc(x.r.notes) + '</div>' : '') : '') },
      ], list, {
        sort: { k: 'name', dir: 'asc' },
        actions: isAdmin() ? (x) => '<button class="btn sm" data-act="att-edit" data-email="' + esc(x.u.email) + '" data-date="' + td + '">' + icon('edit') + 'Edit</button>' : null,
      }) + '</div>';
      return h;
    }

    if (st.tab !== 'team') {
      const mine = rowsM.filter((r) => r.email.toLowerCase() === myEmail());
      const hrs = mine.map(attHours).filter(Boolean);
      h += '<div class="kpis">' + kpi('Days present', String(mine.filter((r) => ['Present', 'Late', 'Half Day'].includes(r.status)).length)) +
        kpi('Late', String(mine.filter((r) => r.status === 'Late').length)) + kpi('Leave', String(mine.filter((r) => r.status === 'Leave').length)) +
        kpi('Average hours', hrs.length ? fmtHours(hrs.reduce((a, b) => a + b, 0) / hrs.length) : '—') + '</div>';
      h += '<div class="card">' + dataTable('att-me', [
        { k: 'date', l: 'Date', primary: true, f: (r) => esc(fmtDate(r.date)) + ' <span class="muted small">' + new Date(r.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' }) + '</span>' },
        { k: 'status', l: 'Status', f: (r) => statusBadge(r.status) },
        { k: 'checkIn', l: 'In', f: (r) => esc(r.checkIn) },
        { k: 'checkOut', l: 'Out / last seen', f: (r) => esc(r.checkOut) },
        { k: 'hours', l: 'Hours', r: true, v: attHours, f: (r) => fmtHours(attHours(r)) },
        { k: 'method', l: 'Working from', f: (r) => esc(r.method) + (r.notes ? '<div class="cell-sub">' + esc(r.notes) + '</div>' : '') },
      ], mine, { sort: { k: 'date', dir: 'desc' }, empty: 'No attendance this month' }) + '</div>';
      return h;
    }

    const members = S.users.filter((u) => u.status === 'Active');
    const days = Number(monthEnd(st.month).slice(8));
    const td = today();
    const byKey = {};
    rowsM.forEach((r) => { byKey[r.email.toLowerCase() + '|' + r.date] = r; });
    // Days before attendance was first recorded are left blank, not marked absent.
    const firstDay = rowsM.reduce((m, r) => (r.method !== 'Manual (Admin)' && (!m || r.date < m) ? r.date : m), '');
    h += '<div class="card"><div class="table-wrap"><table class="data att-grid"><thead><tr><th>Member</th>';
    for (let d = 1; d <= days; d++) {
      const ds = st.month + '-' + pad(d);
      const wd = new Date(ds + 'T00:00:00').getDay();
      h += '<th' + (wd === 0 ? ' style="color:var(--muted)"' : '') + '>' + d + '</th>';
    }
    h += '<th>P</th><th>L</th><th>LV</th><th>A</th></tr></thead><tbody>';
    S.attGrid = [];
    members.forEach((u) => {
      const cnt = { P: 0, L: 0, LV: 0, A: 0 };
      const line = [u.name];
      h += '<tr><td><div style="display:flex;gap:8px;align-items:center">' + avatar(u, 26) + '<div><b>' + esc(u.name) + '</b><div class="cell-sub">' + esc(u.designation || u.role) + '</div></div></div></td>';
      for (let d = 1; d <= days; d++) {
        const ds = st.month + '-' + pad(d);
        const r = byKey[u.email.toLowerCase() + '|' + ds];
        const wd = new Date(ds + 'T00:00:00').getDay();
        let code = r ? ATT_CODE[r.status] || '?' : (firstDay && ds >= firstDay && ds < td && wd !== 0 ? 'A' : '');
        if (code === 'P' || code === 'L' || code === 'H') cnt.P++;
        if (code === 'L') cnt.L++;
        if (code === 'LV') cnt.LV++;
        if (code === 'A') cnt.A++;
        line.push(code);
        const tip = r ? r.status + (r.checkIn ? ' · ' + r.checkIn : '') + (r.checkOut ? '–' + r.checkOut : '') + (r.notes ? ' · ' + r.notes : '') : (code === 'A' ? 'No attendance' : '');
        h += '<td>' + (code || isAdmin() ? '<span class="att-cell ' + code + (isAdmin() ? ' clickable' : '') + '" title="' + esc(tip) + '"' + (isAdmin() ? ' data-act="att-edit" data-email="' + esc(u.email) + '" data-date="' + ds + '"' : '') + '>' + (code || '·') + '</span>' : '') + '</td>';
      }
      h += '<td><b>' + cnt.P + '</b></td><td>' + cnt.L + '</td><td>' + cnt.LV + '</td><td>' + cnt.A + '</td></tr>';
      S.attGrid.push(line.concat([cnt.P, cnt.L, cnt.LV, cnt.A]));
    });
    h += '</tbody></table></div></div><p class="small muted">P present · L late (after ' + esc((S.settings.attendance || {}).startTime || '10:00') + ') · H half day · LV leave · HO holiday · A no attendance on a working day (Sundays skipped).' + (isAdmin() ? ' Click a day to correct it.' : '') + '</p>';
    return h;
  }
  viewAttendance.after = function () {
    const st = ui('attendance');
    if (!S.attRows) S.attRows = {};
    if (!S.attRows[st.month] && S.attLoading !== st.month) {
      S.attLoading = st.month;
      api('attendanceList', { from: st.month + '-01', to: monthEnd(st.month) }).then((r) => {
        S.attRows[st.month] = r.rows;
        S.attLoading = null;
        if (route().page === 'attendance') renderPage();
      }).catch((e) => { S.attLoading = null; toast(e.message, true); });
    }
    if (!S.ips) publicIps().then(() => { if (route().page === 'attendance') renderPage(); });
  };

  function openAttEdit(email, date) {
    const u = S.users.find((x) => x.email.toLowerCase() === email.toLowerCase());
    const r = (S.attRows[ui('attendance').month] || []).find((x) => x.email.toLowerCase() === email.toLowerCase() && x.date === date) || {};
    openModal('Attendance · ' + (u ? u.name : email) + ' · ' + fmtDate(date), '<div class="form-grid">' +
      '<label class="field">Status<select class="input" name="status">' + ATT_STATUS.map((s) => '<option' + (s === (r.status || 'Present') ? ' selected' : '') + '>' + s + '</option>').join('') + '</select></label><span></span>' +
      '<label class="field">In<input class="input" type="time" name="checkIn" value="' + esc(r.checkIn || '') + '"></label>' +
      '<label class="field">Out<input class="input" type="time" name="checkOut" value="' + esc(r.checkOut || '') + '"></label>' +
      '<label class="field full">Note<input class="input" name="notes" value="' + esc(r.notes || '') + '" placeholder="e.g. Site visit, sick leave"></label></div>' +
      (r.ip ? '<p class="small muted">Marked from ' + esc(r.method || '') + ' · IP ' + esc(r.ip) + '</p>' : ''), {
      submit: 'Save',
      onSubmit: async (f) => {
        await api('attendanceSave', { record: { email: email, date: date, status: f.status.value, checkIn: f.checkIn.value, checkOut: f.checkOut.value, notes: f.notes.value } });
        delete S.attRows[ui('attendance').month];
        toast('Attendance updated');
        renderPage();
      },
    });
  }

  // ---------------------------------------------------------------------------
  // My account — each member's own profile, salary, advances, expenses
  // ---------------------------------------------------------------------------
  function mySalary(month) {
    const me = S.me;
    return salaryWithCarry(me.employee, month, { exp: me.expenses || [], adv: me.advances || [], pays: me.payments || [], exppays: me.expensePayments || [], ret: (me.moneyIn || []).filter((x) => x.type === 'Advance returned'), sheet: me.salarySheet, leaves: me.leaveDays || [] });
  }

  function viewMe() {
    return approvalsCard() + viewMeInner();
  }
  function viewMeInner() {
    const u = S.user;
    const st = ui('me');
    if (!st.month) st.month = lastMonth();
    let h = '<div class="card" style="margin-bottom:16px"><div class="card-body" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">' +
      '<label title="Change photo" style="cursor:pointer;position:relative">' + avatar(u, 72) +
      '<input type="file" accept="image/*" id="photo-input" style="display:none"><span class="badge" style="position:absolute;bottom:-6px;left:50%;transform:translateX(-50%);background:var(--surface)">Edit</span></label>' +
      '<div style="flex:1;min-width:200px"><h1>' + esc(u.name) + '</h1><div class="detail-meta"><span>' + esc(u.email) + '</span>' + accessBadge(u) + '</div>' +
      (u.photo ? '<button class="btn ghost sm" data-act="photo-remove" style="margin-top:6px;padding-left:0">Remove photo</button>' : '<div class="small muted" style="margin-top:6px">Click the circle to add your photo</div>') + '</div>' +
      '<div class="page-actions"><a class="btn" href="#/attendance">' + icon('attendance') + 'My attendance</a><a class="btn" href="#/estimates">' + icon('estimate') + 'My estimates</a></div></div></div>';

    const me = S.me || {};
    const e = me.employee;
    if (!e) {
      return h + '<div class="card"><div class="empty">Your login is not linked to an employee record yet, so salary details can’t be shown.<br>Ask an Admin to link it in Settings → Members.</div></div>';
    }
    const s = mySalary(st.month);
    const status = slipStatus(s);
    h += ledgerCard(e, 'me');
    h += '<div class="filters"><input class="input" type="month" data-filter="month" value="' + esc(st.month) + '" aria-label="Month">' + rangeTag(st.month) + '</div>';
    h += '<div class="kpis">' + kpi('Monthly salary', inr(salaryAt(e, cycleOf(today()))), esc([e.empCode, e.joiningDate && 'Joined ' + fmtDate(e.joiningDate), e.leavingDate && 'Left ' + fmtDate(e.leavingDate)].filter(Boolean).join(' · '))) +
      kpi('+ Expenses · ' + fmtMonth(st.month), inr(s.expenses), plural(s.exp.length, 'entry').replace('entrys', 'entries'), 'good') +
      kpi('− Advances · ' + fmtMonth(st.month), inr(s.advances), plural(s.adv.length, 'advance'), s.advances ? 'bad' : '') +
      kpi('Net payable', inr(s.net), status === 'Paid' ? 'Paid on ' + fmtDate(s.pay.paidDate) : status === 'Partial' ? 'Balance ' + inr(s.balance) : 'Not paid yet') + '</div>';

    h += '<div class="two-col"><div class="card"><div class="card-head"><h2>Salary slip · ' + esc(fmtMonth(st.month)) + ' <span class="small muted">(' + esc(cycleLabel(st.month)) + ')</span></h2>' + statusBadge(status) + '</div><div class="card-body"><div class="breakdown">' +
      slipRows(s, st.month, true) +
      '</div>' + (e.bankDetails ? '<p class="small muted" style="margin-bottom:0">Paid to: ' + esc(e.bankDetails) + '</p>' : '') + '</div></div>';
    const hist = [];
    for (let i = 0; i < 12; i++) {
      const m = addMonths(cycleOf(today()), -i);
      if (e.joiningDate && cycleRange(m).to < e.joiningDate) break;
      const hs = mySalary(m);
      if (slipStatus(hs) === 'Not due' && m < lastMonth()) continue;
      hist.push(Object.assign({ id: m }, hs));
    }
    h += '<div class="card"><div class="card-head"><h2>Last 12 months</h2></div><div class="card-body">' + dataTable('me-hist', [
      { k: 'month', l: 'Month', primary: true, f: (x) => esc(fmtMonth(x.month)) },
      { k: 'net', l: 'Net', r: true, v: (x) => x.net, f: (x) => inr(x.net) + (x.overOut ? '<div class="cell-sub">' + inr(x.overOut) + ' cut from ' + esc(fmtMonth(x.overTo)) + '</div>' : '') },
      { k: 'paid', l: 'Paid', r: true, v: (x) => x.paid, f: (x) => (x.pay ? inr(x.paid) + (slipStatus(x) === 'Partial' ? '<div class="cell-sub">bal ' + inr(x.balance) + '</div>' : '') : slipStatus(x) === 'Paid' ? statusBadge('Paid') + '<div class="cell-sub">covered by advances</div>' : statusBadge(slipStatus(x))) },
    ], hist, { onRow: 'me-month' }) + '</div></div></div>';

    h += paymentsTable('me-pays', S.me.salaryLines || [], st.month);
    h += '<h2 style="margin:8px 0 10px">My expenses · ' + esc(fmtMonth(st.month)) + '</h2><div class="card" style="margin-bottom:16px">' + dataTable('me-exp', [
      { k: 'date', l: 'Date', f: (r) => esc(fmtDate(r.date)) },
      { k: 'expenseType', l: 'Expense', primary: true, f: (r) => '<b>' + esc(r.expenseType) + '</b>' + (r.fromTo ? '<div class="cell-sub">' + esc(r.fromTo) + '</div>' : '') },
      { k: 'km', l: 'Km × rate', r: true, f: (r) => (r.km ? esc(r.km) + ' km × ' + inr(r.rate) : '') },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], s.exp, { sort: { k: 'date', dir: 'desc' }, empty: 'No expenses added for this month' }) + '</div>';
    h += '<h2 style="margin:8px 0 10px">My advances</h2><div class="card">' + dataTable('me-adv', [
      { k: 'date', l: 'Date', primary: true, f: (r) => esc(fmtDate(r.date)) },
      { k: 'salaryMonth', l: 'Deducted from', f: (r) => esc(fmtMonth(r.salaryMonth)) },
      { k: 'mode', l: 'Mode', f: (r) => esc(r.mode) },
      { k: 'amount', l: 'Amount', r: true, total: true, v: (r) => num(r.amount), f: (r) => inr(r.amount) },
    ], (S.me.advances || []).filter((r) => r.salaryMonth === st.month || r.date.slice(0, 7) === st.month), { sort: { k: 'date', dir: 'desc' }, empty: 'No advances this month' }) + '</div>';
    return h;
  }
  viewMe.after = function () {
    const inp = $('#photo-input');
    if (inp) inp.addEventListener('change', () => { if (inp.files[0]) uploadPhoto(inp.files[0]); });
  };

  function uploadPhoto(file) {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = async () => {
      const size = 160;
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const side = Math.min(img.width, img.height);
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      let q = 0.82;
      let data = c.toDataURL('image/jpeg', q);
      while (data.length > 40000 && q > 0.3) { q -= 0.12; data = c.toDataURL('image/jpeg', q); }
      try { await savePhoto(data); toast('Photo updated'); } catch (e) { toast(e.message, true); }
    };
    img.onerror = () => toast('Could not read this image', true);
    img.src = url;
  }
  async function savePhoto(data) {
    const r = await api('setPhoto', { photo: data });
    S.user.photo = r.photo;
    const mine = S.users.find((x) => x.id === S.user.id);
    if (mine) mine.photo = r.photo;
    renderShell();
    renderPage();
  }

  // ---------------------------------------------------------------------------
  // Duplicates — same date, party and amount entered twice (e.g. once by hand
  // and once by the Day Book import), and clients / employees with one name.
  // ---------------------------------------------------------------------------
  const normName = (x) => String(x || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const DUP_RULES = [
    ['Clients', 'Clients with the same name', (r) => normName(r.name), true, (r) => r.name + (r.clientCode ? ' · ' + r.clientCode : '')],
    ['Employees', 'Employees with the same name', (r) => normName(r.name), true, (r) => r.name + (r.designation ? ' · ' + r.designation : '')],
    ['ClientPayments', 'Client payments', (r) => [r.date, r.clientId, num(r.amount)].join('|'), false, (r) => fmtDate(r.date) + ' · ' + clientName(r.clientId) + ' · ' + inr(r.amount)],
    ['ClientWork', 'Site labour / material', (r) => [r.date, r.clientId, r.costType, num(r.amount)].join('|'), false, (r) => fmtDate(r.date) + ' · ' + clientName(r.clientId) + ' · ' + r.costType + ' · ' + inr(r.amount) + (r.description ? ' · ' + r.description : '')],
    ['OfficeExpenses', 'Office expenses', (r) => [r.date, r.category, num(r.amount)].join('|'), false, (r) => fmtDate(r.date) + ' · ' + r.category + ' · ' + inr(r.amount) + (r.description ? ' · ' + r.description : '')],
    ['EmployeeExpenses', 'Employee expenses', (r) => [r.date, r.employeeId, r.expenseType, num(r.amount)].join('|'), false, (r) => fmtDate(r.date) + ' · ' + empName(r.employeeId) + ' · ' + r.expenseType + ' · ' + inr(r.amount)],
    ['SalaryAdvances', 'Salary advances', (r) => [r.date, r.employeeId, num(r.amount)].join('|'), false, (r) => fmtDate(r.date) + ' · ' + empName(r.employeeId) + ' · ' + inr(r.amount)],
  ];
  const isImported = (r) => /\[import:/.test(r.notes || '');
  function linkedCount(table, id) {
    if (table === 'Clients') return rows('ClientWork').concat(rows('ClientPayments')).filter((x) => x.clientId === id).length;
    return rows('EmployeeExpenses').concat(rows('SalaryAdvances'), rows('SalaryPayments')).filter((x) => x.employeeId === id).length;
  }
  function findDuplicates() {
    const groups = [];
    DUP_RULES.forEach(([table, label, key, merge, describe]) => {
      const by = {};
      rows(table).forEach((r) => { const k = key(r); if (k) (by[k] = by[k] || []).push(r); });
      Object.keys(by).filter((k) => by[k].length > 1).forEach((k) => {
        const list = by[k].slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        // Different Day Book lines that only share date and amount (e.g. paid to Farman vs Sonu) are not duplicates.
        if (!merge && list.every(isImported) && new Set(list.map((r) => [normName(r.description || r.notes), r.billNo || '', r.reference || ''].join('|'))).size === list.length) return;
        let keep = list[0];
        let likely = merge;
        let why = merge ? 'Same name — linked entries will be moved to the one you keep' : '';
        if (merge) keep = list.slice().sort((a, b) => linkedCount(table, b.id) - linkedCount(table, a.id))[0];
        else {
          const imp = list.filter(isImported);
          const man = list.filter((r) => !isImported(r));
          const t = list.map((r) => new Date(r.createdAt || 0).getTime());
          if (imp.length && man.length) { likely = true; keep = imp[0]; why = 'Entered by hand and also imported from the Day Book'; }
          else if (Math.max.apply(null, t) - Math.min.apply(null, t) < 30 * 60000 && !imp.length) { likely = true; why = 'Entered twice within a few minutes'; }
          else why = imp.length ? 'Separate lines in the Day Book (e.g. 6 chairs bought the same day) — probably genuine' : 'Same date and amount — check before removing';
        }
        groups.push({ id: table + ':' + k, table, label, merge, describe, list, keep: keep.id, likely, why });
      });
    });
    return groups;
  }

  function duplicatesHtml() {
    const groups = findDuplicates();
    const st = ui('dups');
    if (!st.sel) st.sel = {};
    if (!st.keep) st.keep = {};
    groups.forEach((g) => { if (!(g.id in st.sel)) st.sel[g.id] = g.likely; if (!st.keep[g.id]) st.keep[g.id] = g.keep; });
    if (!groups.length) return '<div class="card"><div class="empty">No duplicates found 🎉</div></div>';
    const n = groups.filter((g) => st.sel[g.id]).reduce((a, g) => a + g.list.length - 1, 0);
    let h = '<p class="muted" style="margin-top:0">' + groups.length + ' groups look alike. Ticked groups are very likely double entries; the others may be genuine — tick them only if you are sure. In each group, choose which entry to keep.</p>' +
      '<div class="filters"><button class="btn primary" data-act="dup-run"' + (n ? '' : ' disabled') + '>' + icon('trash') + 'Remove ' + n + ' duplicate' + (n === 1 ? '' : 's') + '</button></div>';
    h += groups.map((g) => '<div class="card" style="margin-bottom:10px"><div class="card-body">' +
      '<label style="display:flex;gap:8px;align-items:flex-start;cursor:pointer"><input type="checkbox" data-dup-sel="' + esc(g.id) + '"' + (st.sel[g.id] ? ' checked' : '') + ' style="margin-top:3px">' +
      '<div><b>' + esc(g.label) + '</b> <span class="badge ' + (g.likely ? 'warn' : '') + '">' + (g.likely ? 'Likely duplicate' : 'Check') + '</span><div class="small muted">' + esc(g.why) + '</div></div></label>' +
      '<div style="margin:8px 0 0 26px">' + g.list.map((r) => '<label style="display:flex;gap:8px;align-items:center;padding:4px 0;font-size:13px"><input type="radio" name="keep-' + esc(g.id) + '" data-dup-keep="' + esc(g.id) + '" value="' + esc(r.id) + '"' + (st.keep[g.id] === r.id ? ' checked' : '') + '>' +
        '<span>' + esc(g.describe(r)) + ' <span class="muted">· ' + (isImported(r) ? 'Day Book import' : 'added by ' + esc(userName(r.createdBy))) + (g.merge ? ' · ' + linkedCount(g.table, r.id) + ' linked entries' : '') + '</span>' + (st.keep[g.id] === r.id ? ' <span class="badge good">keep</span>' : '') + '</span></label>').join('') + '</div>' +
      '</div></div>').join('');
    return h;
  }

  async function runDuplicates(btn) {
    const st = ui('dups');
    const groups = findDuplicates().filter((g) => st.sel[g.id]);
    if (!groups.length || !confirm('Remove the duplicates in ' + groups.length + ' groups? This cannot be undone.')) return;
    btn.disabled = true;
    btn.textContent = 'Removing…';
    let removed = 0;
    const errors = [];
    const byTable = {};
    for (const g of groups) {
      const keep = st.keep[g.id] || g.keep;
      const others = g.list.map((r) => r.id).filter((id) => id !== keep);
      if (g.merge) {
        try { const r = await api('mergeRecords', { table: g.table, keepId: keep, removeIds: others }); removed += r.removed; } catch (e) { errors.push(g.describe(g.list[0]) + ': ' + e.message); }
      } else (byTable[g.table] = byTable[g.table] || []).push(...others);
    }
    for (const t of Object.keys(byTable)) {
      try { const r = await api('removeMany', { table: t, ids: byTable[t] }); removed += r.removed; } catch (e) { errors.push(t + ': ' + e.message); }
    }
    S.ui.dups = {};
    await loadAll();
    toast(removed + ' duplicate entries removed' + (errors.length ? ' · ' + errors.length + ' could not be removed' : ''), !!errors.length);
    if (errors.length) alert(errors.join('\n'));
    renderPage();
  }

  // ---------------------------------------------------------------------------
  // Documents — estimates, approved designs, agreements, site photos. Stored in
  // a private Google Drive folder; attached to a client or to an estimate.
  // ---------------------------------------------------------------------------
  const DOC_KINDS = ['Approved design', 'Estimate', 'Agreement', 'Site photo', 'Bill / Invoice', 'Other'];
  const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  if (!S.docs) S.docs = {};

  function loadDocs(key) {
    if (S.docsLoading === key) return;
    S.docsLoading = key;
    const params = key.startsWith('c:') ? { clientId: key.slice(2) } : { estimateNo: key.slice(2) };
    api('docList', params).then((r) => {
      S.docs[key] = r.docs;
      S.docsLoading = null;
      if ($('[data-docs="' + key + '"]')) refreshDocs(key);
    }).catch((e) => { S.docsLoading = null; S.docs[key] = []; toast(e.message, true); });
  }

  function docsListHtml(key) {
    const docs = S.docs[key];
    if (!docs) return '<div class="loading" style="min-height:100px"><div class="spinner"></div></div>';
    if (!docs.length) return '<div class="empty">No files yet</div>';
    return dataTable('docs-' + key, [
      { k: 'name', l: 'File', primary: true, f: (d) => '<a href="#" data-act="doc-view" data-id="' + esc(d.id) + '"><b>' + esc(d.name) + '</b></a>' + (d.notes ? '<div class="cell-sub">' + esc(d.notes) + '</div>' : '') },
      { k: 'kind', l: 'Type', f: (d) => '<span class="badge' + (d.kind === 'Approved design' ? ' good' : '') + '">' + esc(d.kind) + '</span>' + (d.estimateNo ? '<div class="cell-sub">' + esc(d.estimateNo) + '</div>' : '') },
      { k: 'createdAt', l: 'Uploaded', f: (d) => esc(fmtStamp(d.createdAt)) + '<div class="cell-sub">by ' + esc(userName(d.createdBy)) + '</div>' },
      { k: 'status', l: 'Approval', v: (d) => d.status, f: (d) => (d.status ? '<span class="badge ' + (d.status === 'Approved' ? 'good' : d.status === 'Rejected' ? 'bad' : '') + '">' + esc(d.status === 'Pending' ? 'Waiting for approval' : d.status) + '</span>' +
        (d.decidedBy ? '<div class="cell-sub">' + esc(userName(d.decidedBy)) + (d.decisionNote ? ' — ' + esc(d.decisionNote) : '') + '</div>' : '') +
        (d.status === 'Pending' && S.approver && String(d.createdBy).toLowerCase() !== myEmail() ? '<div style="margin-top:4px"><button class="btn sm primary" data-act="doc-decide" data-d="Approved" data-id="' + esc(d.id) + '" data-key="' + esc(key) + '">Approve</button> <button class="btn sm" data-act="doc-decide" data-d="Rejected" data-id="' + esc(d.id) + '" data-key="' + esc(key) + '">Reject</button></div>' : '') : '') },
      { k: 'size', l: 'Size', r: true, v: (d) => num(d.size), f: (d) => fmtSize(num(d.size)) },
      { k: 'act', l: '', f: (d) => '<button class="btn ghost sm" data-act="doc-view" data-id="' + esc(d.id) + '">' + icon('download') + 'Open</button>' +
        (canWrite() || String(d.createdBy).toLowerCase() === myEmail() ? '<button class="btn ghost sm icon danger" title="Delete" data-act="doc-del" data-id="' + esc(d.id) + '" data-key="' + esc(key) + '">' + icon('trash') + '</button>' : '') },
    ], docs, { sort: { k: 'createdAt', dir: 'desc' } });
  }

  function docsPanel(key, canUpload) {
    if (!S.docs[key]) loadDocs(key);
    return '<div data-docs="' + esc(key) + '">' + (canUpload ? '<div class="card" data-doc-form="' + esc(key) + '" style="margin-bottom:12px"><div class="card-body"><div class="filters" style="margin:0">' +
      '<select class="input" name="kind" aria-label="Type">' + DOC_KINDS.map((k) => '<option>' + k + '</option>').join('') + '</select>' +
      '<input class="input" type="file" name="files" multiple accept=".pdf,image/*,.doc,.docx,.xls,.xlsx,.ppt,.pptx" style="height:auto;padding:6px;flex:1;min-width:200px">' +
      '<input class="input" name="notes" placeholder="Note (optional)" style="flex:1;min-width:160px">' +
      '<button class="btn primary" type="button" data-act="doc-upload">' + icon('plus') + 'Upload</button></div>' +
      '<div class="small muted" style="margin-top:6px">PDF, photos or Office files, up to 10 MB each. Files stay private to the team.</div></div></div>' : '') +
      '<div class="card" data-docs-list="' + esc(key) + '">' + docsListHtml(key) + '</div></div>';
  }
  function refreshDocs(key) {
    const el = $('[data-docs-list="' + key + '"]');
    if (el) el.innerHTML = docsListHtml(key);
  }

  function readAsBase64(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1] || '');
      r.onerror = () => rej(new Error('Could not read ' + file.name));
      r.readAsDataURL(file);
    });
  }

  async function uploadDocs(form) {
    const key = form.dataset.docForm;
    const field = (n) => $('[name=' + n + ']', form);
    const files = Array.from(field('files').files);
    if (!files.length) return toast('Choose a file first', true);
    const big = files.find((f) => f.size > 10 * 1024 * 1024);
    if (big) return toast(big.name + ' is larger than 10 MB', true);
    const btn = $('[data-act=doc-upload]', form);
    btn.disabled = true;
    const base = key.startsWith('c:') ? { clientId: key.slice(2) } : { estimateNo: key.slice(2) };
    let done = 0;
    try {
      for (const f of files) {
        btn.textContent = 'Uploading ' + (done + 1) + ' of ' + files.length + '…';
        const data = await readAsBase64(f);
        const r = await api('docUpload', Object.assign({ kind: field('kind').value, name: f.name, mime: f.type || 'application/octet-stream', data: data, notes: field('notes').value }, base));
        (S.docs[key] = S.docs[key] || []).push(r.doc);
        done++;
      }
      toast(plural(done, 'file') + ' uploaded');
      field('files').value = '';
      field('notes').value = '';
    } catch (e) { toast(e.message, true); }
    btn.disabled = false;
    btn.innerHTML = icon('plus') + 'Upload';
    Object.keys(S.docs).forEach((k) => { if (k !== key) delete S.docs[k]; });
    refreshDocs(key);
    if (S.est && S.est.estimateNo && key === 'e:' + S.est.estimateNo && route().page === 'estimates') renderPage();
  }

  async function viewDoc(id) {
    const w = window.open('', '_blank');
    if (w) w.document.write('<p style="font-family:sans-serif">Opening…</p>');
    try {
      const r = await api('docGet', { id: id });
      const bin = atob(r.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
      if (w && /^(application\/pdf|image\/)/.test(r.mime)) w.location.href = url;
      else {
        if (w) w.close();
        const a = document.createElement('a');
        a.href = url;
        a.download = r.name;
        a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      if (w) w.close();
      toast(e.message, true);
    }
  }

  function openEstimateFiles() {
    const e = S.est;
    const key = 'e:' + e.estimateNo;
    openModal('Files · ' + e.estimateNo + ' · ' + (e.client.name || ''), docsPanel(key, true) +
      '<p class="small muted">Files added here also show on the client page once this estimate is linked to a client.</p>', { wide: true, foot: '' });
    $('.modal-foot') && $('.modal-foot').remove();
  }

  function openLinkClient() {
    const e = S.est;
    const clients = rows('Clients').slice().sort((a, b) => a.name.localeCompare(b.name));
    const guess = clients.find((c) => normName(c.name) === normName(e.client.name));
    openModal('Link ' + e.estimateNo + ' to a client', '<label class="field">Client<select class="input" name="clientId">' +
      clients.map((c) => '<option value="' + esc(c.id) + '"' + (guess && guess.id === c.id ? ' selected' : '') + '>' + esc(c.name + (c.clientCode ? ' · ' + c.clientCode : '')) + '</option>').join('') + '</select>' +
      '<span class="field-hint">The estimate and its files will show on that client’s page. If the client has no approved amount yet, the estimate total is used.</span></label>', {
      submit: 'Link',
      onSubmit: async (f) => {
        const r = await api('estimateLinkClient', { estimateNo: e.estimateNo, clientId: f.clientId.value });
        S.estimates = r.estimates;
        const i = rows('Clients').findIndex((c) => c.id === r.client.id);
        if (i >= 0) S.data.Clients[i] = r.client;
        S.est.clientId = r.client.id;
        Object.keys(S.docs).forEach((k) => delete S.docs[k]);
        toast('Linked to ' + r.client.name);
        renderPage();
      },
    });
  }

  function clientEstimates(c) {
    const nos = new Set((S.estimates || []).filter((x) => x.clientId === c.id).map((x) => x.estimateNo));
    if (c.estimateRef) nos.add(c.estimateRef);
    return estLatestList().filter((r) => nos.has(r.estimateNo));
  }

  // ---------------------------------------------------------------------------
  // Rules & Guides (Settings) — stored in the sheet, written by Admins in the app
  // ---------------------------------------------------------------------------
  const GUIDE_UI = {
    en: { search: 'Search rules & guides…', steps: 'steps', need: 'What you need', done: 'done', mark: 'Mark as done', reset: 'Start over', print: 'Print', back: 'All rules & guides', by: 'Contact', updated: 'Updated', whatsapp: 'WhatsApp', stuck: 'Stuck? Send a photo of the screen to', none: 'No rules or guides yet', allDone: 'All steps done 🎉', progress: (d, n) => d + ' of ' + n + ' steps done' },
    hi: { search: 'नियम और गाइड खोजिए…', steps: 'स्टेप', need: 'क्या चाहिए', done: 'पूरे', mark: 'हो गया', reset: 'फिर से शुरू', print: 'प्रिंट', back: 'सभी नियम और गाइड', by: 'संपर्क', updated: 'अपडेट', whatsapp: 'WhatsApp', stuck: 'अटक गए? स्क्रीन की फ़ोटो भेजिए', none: 'अभी कोई नियम या गाइड नहीं है', allDone: 'सारे स्टेप पूरे 🎉', progress: (d, n) => n + ' में से ' + d + ' स्टेप पूरे' },
  };
  const guideLang = () => (store.get('am_lang') === 'hi' ? 'hi' : 'en');
  const tr = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? (o[guideLang()] || o.en || o.hi || '') : (o || ''));
  function gfmt(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/`(.+?)`/g, '<code>$1</code>')
      .replace(/\[\[(.+?)\]\]/g, '<kbd>$1</kbd>')
      .replace(/\b((?:[a-z0-9-]+\.)+(?:com|in|org|net)(?:\/[\w\-./]*)?)/gi, (m) => '<a href="https://' + m + '" target="_blank" rel="noopener">' + m + '</a>');
  }
  function renumberSteps() { $$('#ge-steps [data-step] .card-body > div:first-child b').forEach((b, k) => { b.textContent = 'Step ' + (k + 1); }); }
  function guideProgress(id) {
    try { return JSON.parse(store.get('am_guide_' + id) || '[]'); } catch (e) { return []; }
  }
  const phonesOf = (u) => String((u && u.phone) || '').split(/[,/;]+/).map((x) => x.replace(/[^\d+]/g, '')).filter((x) => x.length >= 10);

  function guideHtml() {
    const guides = S.guides || [];
    const st = ui('guide');
    const L = GUIDE_UI[guideLang()];
    const langSwitch = '<div class="lang-switch" role="group" aria-label="Language">' +
      [['en', 'English'], ['hi', 'हिंदी']].map((x) => '<button type="button" data-act="guide-lang" data-id="' + x[0] + '" class="' + (guideLang() === x[0] ? 'active' : '') + '">' + x[1] + '</button>').join('') + '</div>';
    const G = guides.find((x) => x.id === st.open);
    if (!G) {
      const q = (st.q || '').toLowerCase();
      const list = guides.filter((x) => !q || JSON.stringify(x.data).toLowerCase().includes(q));
      const missing = (window.UL_GUIDE_TEMPLATES || []).filter((t) => !guides.some((g) => g.data.title && g.data.title.en === t.title.en));
      let h = '<div class="guide-top"><input class="input search" type="search" data-guide-q placeholder="' + esc(L.search) + '" value="' + esc(st.q || '') + '">' + langSwitch +
        (isAdmin() ? '<button class="btn primary" data-act="guide-edit" data-id="">' + icon('plus') + 'New rule / guide</button>' : '') + '</div>';
      if (isAdmin() && missing.length) h += '<div class="notice" style="margin:0 0 14px">Starter guide available: ' + missing.map((t, i) => '<a href="#" data-act="guide-starter" data-id="' + i + '"><b>' + esc(t.title.en) + '</b></a>').join(', ') + ' — click to add it, then edit it as you like.</div>';
      h += list.length ? '<div class="guide-cards">' + list.map((x) => {
        const d = x.data;
        const pr = guideProgress(x.id).length;
        return '<a href="#" class="card guide-card" data-act="guide-open" data-id="' + esc(x.id) + '"><div class="gi">' + esc(d.icon || '📘') + '</div><div><div class="badge">' + esc(tr(d.category)) + '</div>' +
          '<h2 style="margin:6px 0 4px">' + esc(tr(d.title)) + '</h2><div class="small muted">' + esc(tr(d.summary)) + '</div>' +
          '<div class="small" style="margin-top:8px">' + (d.steps || []).length + ' ' + L.steps + (pr ? ' · ' + pr + ' ' + L.done : '') + '</div></div></a>';
      }).join('') + '</div>' : '<div class="empty">' + L.none + '</div>';
      return h;
    }
    const g = G.data;
    const steps = g.steps || [];
    const done = guideProgress(G.id);
    const pct = steps.length ? Math.round(done.length / steps.length * 100) : 0;
    const a = g.contact ? S.users.find((u) => String(u.email).toLowerCase() === String(g.contact).toLowerCase()) : null;
    const phones = phonesOf(a);
    let h = '<div class="guide">';
    h += '<div class="guide-top"><a href="#" class="back" data-act="guide-open" data-id="">' + icon('back') + L.back + '</a>' +
      '<div class="sp">' + langSwitch + (isAdmin() ? '<button class="btn sm" data-act="guide-edit" data-id="' + esc(G.id) + '">' + icon('edit') + 'Edit</button><button class="btn sm danger" data-act="guide-del" data-id="' + esc(G.id) + '">' + icon('trash') + '</button>' : '') +
      '<button class="btn sm" data-act="guide-print">' + icon('print') + L.print + '</button></div></div>';
    h += '<div class="card guide-head"><div class="card-body"><div class="badge accent">' + esc(tr(g.category)) + (g.updated ? ' · ' + L.updated + ' ' + esc(g.updated) : '') + '</div>' +
      '<h1 style="margin:10px 0 6px">' + (g.icon ? esc(g.icon) + ' ' : '') + esc(tr(g.title)) + '</h1><p class="muted" style="margin:0">' + gfmt(tr(g.summary)) + '</p>';
    if (g.needs && g.needs.length) h += '<div class="small muted" style="margin:14px 0 6px">' + L.need + '</div><div class="guide-needs">' + g.needs.map((n) => '<span>' + esc(n.icon || '') + ' ' + esc(tr(n)) + '</span>').join('') + '</div>';
    if (a) {
      h += '<div class="guide-author"><div style="display:flex;gap:10px;align-items:center">' + avatar(a, 36) + '<div><div class="small muted">' + L.by + '</div><b>' + esc(a.name) + '</b> · ' + esc(a.designation || '') + '</div></div><div class="sp">' +
        phones.map((ph) => '<a class="btn sm" href="tel:' + (ph.startsWith('+') ? ph : '+91' + ph.slice(-10)) + '">📞 ' + esc(ph) + '</a>').join('') +
        (phones[0] ? '<a class="btn sm" href="https://wa.me/91' + esc(phones[0].slice(-10)) + '" target="_blank" rel="noopener">💬 ' + L.whatsapp + '</a>' : '') +
        '<a class="btn sm" href="mailto:' + esc(a.email) + '">✉️ ' + esc(a.email) + '</a></div></div>';
    }
    if (steps.length > 1) {
      h += '<div class="guide-progress"><div class="bar"><i style="width:' + pct + '%"></i></div><span class="small">' + (done.length === steps.length ? L.allDone : L.progress(done.length, steps.length)) + '</span>' +
        (done.length ? '<button class="btn ghost sm" data-act="guide-reset" data-id="' + esc(G.id) + '">' + L.reset + '</button>' : '') + '</div>';
    }
    h += '</div></div>';
    steps.forEach((s, i) => {
      const isDone = done.includes(i);
      h += '<div class="card guide-step' + (isDone ? ' done' : '') + '"><div class="card-body"><div class="gs-head"><div class="gs-num">' + (isDone ? '✓' : i + 1) + '</div>' +
        '<h2>' + esc(tr(s.title)) + '</h2>' + (tr(s.tag) ? '<span class="badge">' + esc(tr(s.tag)) + '</span>' : '') + '</div>';
      const items = (s.items || []).map(tr).filter(Boolean);
      if (items.length) h += '<ol class="gs-list">' + items.map((it) => '<li>' + gfmt(it) + '</li>').join('') + '</ol>';
      const t = s.table && (s.table[guideLang()] && s.table[guideLang()].length ? s.table[guideLang()] : s.table.en);
      if (t && t.length > 1) {
        const head = t[0];
        h += '<div class="table-wrap" style="margin-top:12px"><table class="data cards"><thead><tr>' + head.map((x) => '<th>' + esc(x) + '</th>').join('') + '</tr></thead><tbody>' +
          t.slice(1).map((r) => '<tr>' + r.map((c, j) => {
            const cls = /^(delete|हटाइए)$/i.test(c) ? 'bad' : /^(don'?t touch|keep|मत छेड़िए)$/i.test(c) ? 'good' : '';
            return '<td data-label="' + esc(head[j] || '') + '"' + (j === 0 ? ' class="primary-cell"' : '') + '>' + (cls ? '<span class="badge ' + cls + '">' + esc(c) + '</span>' : gfmt(c)) + '</td>';
          }).join('') + '</tr>').join('') + '</tbody></table></div>';
      }
      if (s.note && tr(s.note)) h += '<div class="guide-note ' + (s.note.type || 'info') + '">' + ({ warn: '⚠️', danger: '⛔', info: 'ℹ️' }[s.note.type] || 'ℹ️') + ' ' + gfmt(tr(s.note)) + '</div>';
      if (steps.length > 1) h += '<div style="margin-top:12px"><label class="guide-check"><input type="checkbox" data-guide-step="' + esc(G.id) + '|' + i + '"' + (isDone ? ' checked' : '') + '> ' + L.mark + '</label></div>';
      h += '</div></div>';
    });
    if (a) h += '<p class="small muted" style="text-align:center">' + L.stuck + ' <b>' + esc(a.name) + '</b>' + (phones.length ? ' · ' + esc(phones.join(' / ')) : '') + '</p>';
    return h + '</div>';
  }

  // ----- Guide editor (Admin): English and Hindi side by side -----
  const lines = (t) => String(t || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const tableText = (rows) => (rows || []).map((r) => r.join(' | ')).join('\n');
  const parseTable = (t) => lines(t).map((l) => l.split('|').map((c) => c.trim()));
  function pairField(label, name, en, hi, area, hint) {
    const tag = (lang, v) => area ? '<textarea class="input" name="' + name + '_' + lang + '" rows="' + area + '">' + esc(v || '') + '</textarea>' : '<input class="input" name="' + name + '_' + lang + '" value="' + esc(v || '') + '">';
    return '<div class="ge-pair"><div class="ge-label">' + label + (hint ? '<span class="field-hint"> · ' + hint + '</span>' : '') + '</div><div class="ge-cols"><label class="field">English' + tag('en', en) + '</label><label class="field">हिंदी' + tag('hi', hi) + '</label></div></div>';
  }
  function stepEditor(s, i) {
    s = s || {};
    const items = s.items || [];
    return '<div class="card ge-step" data-step><div class="card-body"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><b>Step ' + (i + 1) + '</b>' +
      '<span class="sp"><button type="button" class="btn ghost sm" data-act="ge-up">↑</button><button type="button" class="btn ghost sm" data-act="ge-down">↓</button><button type="button" class="btn ghost sm danger" data-act="ge-remove">' + icon('trash') + '</button></span></div>' +
      pairField('Step title', 's_title', s.title && s.title.en, s.title && s.title.hi) +
      pairField('Tag', 's_tag', s.tag && s.tag.en, s.tag && s.tag.hi, 0, 'optional, e.g. Target PC · 15–30 min') +
      pairField('Points', 's_items', items.map((x) => x.en || '').join('\n'), items.map((x) => x.hi || '').join('\n'), 5, 'one point per line, same order in both languages') +
      pairField('Table', 's_table', tableText(s.table && s.table.en), tableText(s.table && s.table.hi), 3, 'optional · one row per line, columns split by | · first line is the heading') +
      '<div class="ge-pair"><div class="ge-label">Note box</div><select class="input" name="s_notetype" style="max-width:220px">' +
      [['', 'No note'], ['info', 'ℹ️ Info'], ['warn', '⚠️ Warning'], ['danger', '⛔ Danger']].map((o) => '<option value="' + o[0] + '"' + ((s.note && s.note.type || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></div>' +
      pairField('Note text', 's_note', s.note && s.note.en, s.note && s.note.hi, 2) + '</div></div>';
  }
  function openGuideEditor(id, preset) {
    const G = (S.guides || []).find((x) => x.id === id);
    const g = preset || (G ? clone(G.data) : { icon: '📘', category: { en: 'Rules', hi: 'नियम' }, steps: [{}] });
    const needs = g.needs || [];
    const body = '<div class="ge">' +
      '<div class="form-grid"><label class="field">Icon (emoji)<input class="input" name="icon" value="' + esc(g.icon || '') + '" maxlength="4"></label>' +
      '<label class="field">Contact person<select class="input" name="contact"><option value="">—</option>' + S.users.filter((u) => u.status === 'Active').map((u) => '<option value="' + esc(u.email) + '"' + (u.email === g.contact ? ' selected' : '') + '>' + esc(u.name + (u.designation ? ' · ' + u.designation : '')) + '</option>').join('') + '</select><span class="field-hint">Their mobile from Settings → Members is shown with call / WhatsApp buttons</span></label></div>' +
      pairField('Category', 'category', g.category && g.category.en, g.category && g.category.hi, 0, 'e.g. Rules, IT, Office') +
      pairField('Title', 'title', g.title && g.title.en, g.title && g.title.hi) +
      pairField('Short description', 'summary', g.summary && g.summary.en, g.summary && g.summary.hi, 2) +
      pairField('What you need', 'needs', needs.map((n) => (n.icon ? n.icon + ' ' : '') + (n.en || '')).join('\n'), needs.map((n) => n.hi || '').join('\n'), 3, 'optional, one per line') +
      '<p class="small muted">Formatting: **bold**, `C:\\path`, [[Enter]] for a key. Links like microsoft.com become clickable.</p>' +
      '<div id="ge-steps">' + (g.steps || []).map(stepEditor).join('') + '</div>' +
      '<button type="button" class="btn" data-act="ge-add">' + icon('plus') + 'Add step / section</button></div>';
    openModal(G ? 'Edit · ' + tr(g.title) : 'New rule / guide', body, {
      wide: true,
      submit: 'Save',
      onSubmit: async (f) => {
        const v = (n) => (f.elements[n] ? f.elements[n].value.trim() : '');
        const pair = (n) => ({ en: v(n + '_en'), hi: v(n + '_hi') });
        const needEn = lines(v('needs_en'));
        const needHi = lines(v('needs_hi'));
        const data = {
          icon: v('icon'), contact: v('contact'), category: pair('category'), title: pair('title'), summary: pair('summary'),
          updated: new Date().toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
          needs: needEn.map((x, k) => { const m = x.match(/^(\p{Extended_Pictographic}\uFE0F?)\s*(.*)$/u); return { icon: m ? m[1] : '', en: m ? m[2] : x, hi: needHi[k] || '' }; }),
          steps: $$('[data-step]', f).map((el) => {
            const q = (n) => $('[name=' + n + ']', el).value.trim();
            const en = lines(q('s_items_en'));
            const hi = lines(q('s_items_hi'));
            const step = { title: { en: q('s_title_en'), hi: q('s_title_hi') }, tag: { en: q('s_tag_en'), hi: q('s_tag_hi') }, items: Array.from({ length: Math.max(en.length, hi.length) }, (_, k) => ({ en: en[k] || '', hi: hi[k] || '' })) };
            const te = parseTable(q('s_table_en'));
            const th = parseTable(q('s_table_hi'));
            if (te.length || th.length) step.table = { en: te, hi: th };
            if (q('s_notetype') && (q('s_note_en') || q('s_note_hi'))) step.note = { type: q('s_notetype'), en: q('s_note_en'), hi: q('s_note_hi') };
            return step;
          }).filter((x) => x.title.en || x.title.hi || x.items.length),
        };
        if (!data.title.en && !data.title.hi) throw new Error('Give it a title');
        const r = await api('guideSave', { guide: { id: G ? G.id : '', sort: G ? G.sort : 0, data: data } });
        S.guides = r.guides;
        if (!G) ui('guide').open = (r.guides.find((x) => x.data.title.en === data.title.en && x.data.title.hi === data.title.hi) || {}).id;
        toast('Saved');
        renderPage();
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Leave requests (Attendance → Leave)
  // ---------------------------------------------------------------------------
  const LEAVE_TYPES = ['Casual leave', 'Sick leave', 'Half day', 'Work from site', 'Other'];
  function leaveDates(r) { return fmtDate(r.fromDate) + (r.toDate && r.toDate !== r.fromDate ? ' → ' + fmtDate(r.toDate) : ''); }
  function leaveHtml() {
    const all = S.leaves || [];
    const mine = all.filter((r) => String(r.email).toLowerCase() === myEmail());
    const toDecide = all.filter((r) => r.canDecide);
    const others = all.filter((r) => String(r.email).toLowerCase() !== myEmail() && !r.canDecide);
    let h = '<div class="filters"><button class="btn primary" data-act="leave-new">' + icon('plus') + 'Request leave</button></div>';
    if (toDecide.length) {
      h += '<h2 style="margin:4px 0 10px">Waiting for your approval</h2>' + toDecide.map((r) => {
        const u = S.users.find((x) => String(x.email).toLowerCase() === String(r.email).toLowerCase()) || { name: r.name };
        return '<div class="card" style="margin-bottom:10px"><div class="card-body" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' + avatar(u, 40) +
          '<div style="flex:1;min-width:200px"><b>' + esc(r.name) + '</b> <span class="muted small">' + esc(r.designation || '') + '</span><div>' + statusBadge(r.type === 'Half day' ? 'Half Day' : 'Leave') + ' ' + esc(r.type) + ' · <b>' + esc(leaveDates(r)) + '</b> · ' + r.days + ' day' + (num(r.days) === 1 ? '' : 's') + '</div>' +
          '<div class="small muted">' + esc(r.reason) + ' · asked ' + esc(fmtStamp(r.createdAt)) + '</div></div>' +
          '<div class="sp"><button class="btn primary" data-act="leave-decide" data-id="' + esc(r.id) + '" data-d="Approved">Approve</button><button class="btn danger" data-act="leave-decide" data-id="' + esc(r.id) + '" data-d="Rejected">Reject</button></div></div></div>';
      }).join('');
    }
    const cols = (withName) => [
      ...(withName ? [{ k: 'name', l: 'Name', primary: true, f: (r) => '<b>' + esc(r.name) + '</b><div class="cell-sub">' + esc(r.designation || '') + '</div>' }] : []),
      { k: 'fromDate', l: 'Dates', primary: !withName, f: (r) => '<b>' + esc(leaveDates(r)) + '</b><div class="cell-sub">' + esc(r.type) + ' · ' + r.days + ' day' + (num(r.days) === 1 ? '' : 's') + '</div>' },
      { k: 'reason', l: 'Reason', f: (r) => esc(r.reason) },
      { k: 'status', l: 'Status', f: (r) => statusBadge(r.status) + (r.decidedBy ? '<div class="cell-sub">by ' + esc(userName(r.decidedBy)) + (r.decisionNote ? ' · ' + esc(r.decisionNote) : '') + '</div>' : '') },
    ];
    h += '<h2 style="margin:16px 0 10px">My requests</h2><div class="card">' + dataTable('leave-mine', cols(false), mine, {
      sort: { k: 'fromDate', dir: 'desc' }, empty: 'No leave requests yet',
    }) + '</div>';
    if (mine.some((r) => r.status === 'Pending')) h += '<p class="small muted">' + mine.filter((r) => r.status === 'Pending').map((r) => '<a href="#" data-act="leave-cancel" data-id="' + esc(r.id) + '">Cancel request for ' + esc(leaveDates(r)) + '</a>').join(' · ') + '</p>';
    if (others.length) h += '<h2 style="margin:16px 0 10px">Team requests</h2><div class="card">' + dataTable('leave-team', cols(true), others, { sort: { k: 'fromDate', dir: 'desc' } }) + '</div>';
    const ap = (S.settings.leaveApprovers || []).map((a) => userName(a.email) + (a.scope === 'sales' ? ' (sales team)' : '')).join(', ');
    if (ap) h += '<p class="small muted">Approvers: ' + esc(ap) + '. Approved days are added to attendance as Leave / Half day automatically.</p>';
    return h;
  }
  function approverRow(a, i) {
    return '<div class="sp" data-apv style="width:100%"><select class="input" name="apv_email" style="flex:1;min-width:180px"><option value="">—</option>' +
      S.users.filter((u) => u.status === 'Active').map((u) => '<option value="' + esc(u.email) + '"' + (String(u.email).toLowerCase() === String(a.email).toLowerCase() ? ' selected' : '') + '>' + esc(u.name + (u.designation ? ' · ' + u.designation : '')) + '</option>').join('') +
      (a.email && !S.users.some((u) => String(u.email).toLowerCase() === String(a.email).toLowerCase()) ? '<option value="' + esc(a.email) + '" selected>' + esc(a.email) + ' (not a member yet)</option>' : '') +
      '</select><select class="input" name="apv_scope" style="width:auto"><option value="all"' + (a.scope !== 'sales' ? ' selected' : '') + '>Everyone</option><option value="sales"' + (a.scope === 'sales' ? ' selected' : '') + '>Sales team only</option></select>' +
      '<button type="button" class="btn ghost sm icon danger" data-act="apv-del">' + icon('trash') + '</button></div>';
  }
  function openLeaveForm() {
    openModal('Request leave', '<div class="form-grid">' +
      '<label class="field">Type<select class="input" name="type">' + LEAVE_TYPES.map((t) => '<option>' + t + '</option>').join('') + '</select></label><span></span>' +
      '<label class="field">From<input class="input" type="date" name="fromDate" value="' + today() + '"></label>' +
      '<label class="field" data-to>To<input class="input" type="date" name="toDate" value="' + today() + '"></label>' +
      '<label class="field full">Reason<textarea class="input" name="reason" rows="3" placeholder="e.g. Family function, fever"></textarea></label></div>', {
      submit: 'Send request',
      onSubmit: async (f) => {
        const r = await api('leaveSubmit', { record: { type: f.type.value, fromDate: f.fromDate.value, toDate: f.type.value === 'Half day' ? f.fromDate.value : f.toDate.value, reason: f.reason.value } });
        S.leaves = r.leaves;
        toast('Leave request sent');
        renderPage();
      },
    });
    const f = $('#modal-root form');
    f.type.addEventListener('change', () => { $('[data-to]', f).classList.toggle('hidden', f.type.value === 'Half day'); });
  }

  // ---------------------------------------------------------------------------
  // Accountant sheet & sync (two-way with the accountant's Day Book)
  // ---------------------------------------------------------------------------
  const RULE_ACTIONS = [['client', 'Client (money in = payment, out = site cost)'], ['office', 'Office expense'], ['staff', 'Employee (advance / salary decided by words)'], ['advance', 'Employee advance'], ['salary', 'Employee salary'], ['site', 'Site cost'], ['ignore', 'Ignore (capital, transfers…)']];
  const KIND_LABEL = { payment: 'Client payment', site: 'Site cost', office: 'Office expense', advance: 'Advance', salary: 'Salary', ignore: 'Not counted' };
  function ruleRow(r) {
    r = r || { dir: 'any', field: 'both', action: 'client' };
    const opt = (arr, v) => arr.map((o) => '<option value="' + o[0] + '"' + (o[0] === v ? ' selected' : '') + '>' + o[1] + '</option>').join('');
    return '<tr data-rule>' +
      '<td><input class="input" name="match" value="' + esc(r.match || '') + '" placeholder="e.g. dwarka, mridul"></td>' +
      '<td><select class="input" name="field">' + opt([['both', 'Narration or remarks'], ['narration', 'Narration'], ['remarks', 'Remarks']], r.field) + '</select></td>' +
      '<td><select class="input" name="dir">' + opt([['any', 'In or out'], ['in', 'Money in (CR)'], ['out', 'Money out (DR)']], r.dir) + '</select></td>' +
      '<td><select class="input" name="action">' + opt(RULE_ACTIONS, r.action) + '</select></td>' +
      '<td><input class="input" name="target" value="' + esc(r.target || '') + '" placeholder="Client / category / employee"' + ' list="rule-targets"></td>' +
      '<td><input class="input" name="unless" value="' + esc(r.unless || '') + '" placeholder="optional"></td>' +
      '<td style="white-space:nowrap"><button type="button" class="btn ghost sm" data-act="rule-up">↑</button><button type="button" class="btn ghost sm icon danger" data-act="rule-del">' + icon('trash') + '</button>' +
      '<input type="hidden" name="note" value="' + esc(r.note || '') + '"><input type="hidden" name="fallback" value="' + esc(r.fallback || 'advance') + '"><input type="hidden" name="costType" value="' + esc(r.costType || '') + '"></td></tr>';
  }
  function accSheetHtml() {
    const m = S.settings.mirror || {};
    const rules = S.settings.dayBookRules || S.defaultRules || [];
    let h = '<div class="card" style="margin-bottom:16px"><div class="card-body"><h2 style="margin:0 0 8px">How it works</h2>' +
      '<div class="flow"><div><b>📒 Accountant’s Google Sheet</b><div class="small muted">Day Book (Date · DR · CR · Narration · Remarks), Salary Sheet, each employee’s expense tab</div></div>' +
      '<div class="arrows"><span>' + (m.readEnabled ? '✅' : '⏸') + ' Sheet → Dashboard</span><span>' + (m.enabled ? '✅' : '⏸') + ' Dashboard → Sheet</span></div>' +
      '<div><b>📊 Dashboard (office data)</b><div class="small muted">Clients, office, salary, dashboard totals</div></div></div>' +
      '<ul class="small" style="line-height:1.8;margin:12px 0 0">' +
      '<li><b>Sheet → Dashboard:</b> every line the accountant writes in the Day Book is read automatically (when anyone opens the dashboard, and every 15 minutes if auto sync is on) and sorted by the rules below into client payments, site costs, office expenses, advances and salary. If a line is changed or deleted in the sheet, the dashboard follows.</li>' +
      '<li><b>Dashboard → Sheet:</b> every payment, site cost, office expense, advance or salary entered in the dashboard is written to the Day Book too, so the accountant’s book stays complete.</li>' +
      '<li>Salaries and designations are also read from the <b>Salary Sheet</b> tab (latest month).</li></ul></div></div>';
    h += '<div class="two-col"><div class="card"><div class="card-head"><h2>Connection</h2>' + (m.readEnabled || m.enabled ? '<span class="badge good">' + (m.spreadsheetId ? 'Connected' : 'On · same office sheet') + '</span>' : '<span class="badge">Off</span>') + '</div><div class="card-body">' +
      '<form id="mirror-form" style="display:flex;flex-direction:column;gap:12px">' +
      '<label class="field">Accountant’s spreadsheet link (optional)<input class="input" name="spreadsheetId" placeholder="Empty = Day Book tab of this same office sheet" value="' + esc(m.spreadsheetId ? 'https://docs.google.com/spreadsheets/d/' + m.spreadsheetId + '/edit' : '') + '"><span class="field-hint">Leave empty when the Day Book, Salary Sheet and employee expense tabs are in the office Google Sheet (as now). Only for a separate file: paste its link and Share it (Editor) with the Google account that owns the Apps Script.</span></label>' +
      '<label class="field">Day Book tab name<input class="input" name="tab" value="' + esc(m.tab || 'Day Book') + '"></label>' +
      '<input type="checkbox" name="readEnabled" checked hidden><p class="small" style="margin:0">✅ <b>Sheet → Dashboard</b> is always on: the Day Book, Salary Sheet and expense tabs are read automatically. If the link above has no “Day Book” tab, the office sheet’s own Day Book is used.</p>' +
      '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="enabled" checked disabled> <b>Dashboard → Sheet</b>: always on — salary, advances, payments and costs go into the Day Book, employee expenses into their own expense tab</label>' +
      '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="expenseTabs"' + (m.expenseTabs !== false ? ' checked' : '') + '> <b>Employee expense tabs</b>: read each employee’s own tab (Divya Singh, Archit Conve Sheet, Ayush…) into Employees &amp; salary → Expenses</label>' +
      '<div class="sp"><button class="btn primary" type="submit">Save &amp; connect</button>' +
      '<button class="btn" type="button" data-act="daybook-sync">' + icon('refresh') + 'Sync now</button><button class="btn" type="button" data-act="daybook-preview">Preview</button>' +
      '<button class="btn" type="button" data-act="mirror-sync">Copy dashboard entries to sheet</button>' + '</div></form>' +
      (m.lastError ? '<div class="notice" style="margin:12px 0 0;border-color:var(--bad,#c00000)"><b>Last sync failed:</b> ' + esc(m.lastError) + '<div class="small">Press “Sync now” again. If it fails again, open Apps Script, run <b>runSyncNow</b> and send the Execution log.</div></div>' : '') +
      (m.lastSync ? '<p class="small muted" style="margin-bottom:0">Last sync: <b>' + esc(fmtStamp(m.lastSync)) + '</b> — ' + esc(m.lastResult || '') + '</p>' : '') +
      '</div></div><div class="card"><div class="card-head"><h2>Good to know</h2></div><div class="card-body small" style="line-height:1.7">' +
      '<p style="margin-top:0">• Columns <b>App Ref</b> and <b>App Sync</b> are added to the Day Book. Please don’t edit or delete them — they link each line to the dashboard.</p>' +
      '<p>• Money that isn’t business income or spending (directors’ capital, own bank transfers) is <b>not counted</b>, by the “Ignore” rules.</p>' +
      '<p>• Lines that don’t match any client go to <b>Unassigned site work</b>; add a rule (e.g. a contractor’s name → client) and press Sync now — they move automatically.</p>' +
      '<p style="margin-bottom:0">• An old Day Book file import is replaced automatically on the first sync, so nothing is counted twice.</p></div></div></div>';
    h += '<div class="card" style="margin-top:16px"><div class="card-head"><h2>Sorting rules</h2><div class="sp"><button class="btn sm" data-act="rule-add">' + icon('plus') + 'Add rule</button><button class="btn sm" data-act="rule-reset">Reset to default rules</button><button class="btn sm primary" data-act="rule-save">Save rules</button></div></div><div class="card-body">' +
      '<p class="small muted" style="margin-top:0">Rules are checked top to bottom; the first one that matches decides. “Text contains” takes several words separated by commas (any of them matches). Lines matching no rule: money in is not counted, money out goes to Unassigned site work.</p>' +
      '<datalist id="rule-targets">' + rows('Clients').map((c) => '<option value="' + esc(c.name) + '">').join('') + list('officeCategories').map((c) => '<option value="' + esc(c) + '">').join('') + rows('Employees').map((e) => '<option value="' + esc(e.name) + '">').join('') + '</datalist>' +
      '<div class="table-wrap"><table class="data rules-table"><thead><tr><th>Text contains</th><th>Look in</th><th>Money</th><th>Treat as</th><th>Goes to</th><th>Not if contains</th><th></th></tr></thead><tbody id="rules-body">' +
      (rules.length ? rules.map(ruleRow).join('') : '<tr><td colspan="7" class="empty">Rules load after the first save or sync — press “Reset to default rules”.</td></tr>') + '</tbody></table></div></div></div>';
    h += '<div id="daybook-preview"></div>';
    return h;
  }
  function bindAccSheet() {
    $('#mirror-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = e.target.elements;
      const btn = $('button[type=submit]', e.target);
      btn.disabled = true;
      try {
        const r = await api('saveSettings', { settings: { mirror: { spreadsheetId: fd.spreadsheetId.value, tab: fd.tab.value, enabled: true, readEnabled: fd.readEnabled.checked, expenseTabs: fd.expenseTabs.checked } } });
        S.settings = r.settings;
        toast('Connected');
        if (r.settings.mirror.readEnabled) await runDayBookSync(true);
        renderPage();
      } catch (ex) { toast(ex.message, true); btn.disabled = false; }
    });
  }
  function collectRules() {
    return $$('#rules-body [data-rule]').map((tr) => {
      const v = (n) => $('[name=' + n + ']', tr).value.trim();
      return { match: v('match'), field: v('field'), dir: v('dir'), action: v('action'), target: v('target'), unless: v('unless'), note: v('note'), fallback: v('fallback'), costType: v('costType') };
    }).filter((r) => r.match);
  }
  async function runDayBookSync(loud, quiet) {
    try {
      let r = await api('dayBookSync');
      if (r.result.busy) { if (loud) toast(r.result.summary); return r.result; }
      // A big first sync is done in parts (Google stops a run after 6 minutes).
      for (let i = 0; r.result.more && i < 6; i++) {
        if (loud) toast('Day Book: ' + r.result.summary);
        r = await api('dayBookSync');
      }
      S.settings.mirror.lastSync = new Date().toISOString();
      S.settings.mirror.lastResult = r.result.summary;
      if (r.result.added || r.result.changed || r.result.removed || r.result.salaryUpdated || r.result.undoneImport) await loadAll();
      if (loud) toast('Day Book synced: ' + r.result.summary);
      return r.result;
    } catch (e) {
      if (quiet) return null; // background try: Google's timer will read it anyway
      S.settings.mirror.lastError = e.message;
      toast((loud ? '' : 'Day Book sync failed: ') + e.message + (loud ? '' : ' — see Settings → Accountant sheet & sync'), true);
      return null;
    }
  }
  // Keep the dashboard current: read the Day Book when the app opens if the last sync is old.
  async function autoDayBookSync() {
    const m = S.settings && S.settings.mirror;
    if (!canWrite() || !m || !m.readEnabled) return;
    // Google's timer reads the Day Book every 15 minutes; the browser only steps in when it hasn't for a while.
    const age = m.lastSync ? Date.now() - new Date(m.lastSync).getTime() : Infinity;
    if (age < (S.autoSync ? 40 : 10) * 60000) return;
    const r = await runDayBookSync(false, true);
    if (r && (r.added || r.changed || r.removed)) { toast('Day Book: ' + r.summary); renderShell(); renderPage(); }
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------
  const LIST_LABELS = {
    workTypes: 'Work types', costTypes: 'Cost types (site)', units: 'Units', projectTypes: 'Project types', clientStatus: 'Client statuses',
    officeCategories: 'Office expense categories', expenseTypes: 'Employee expense types', paymentModes: 'Payment modes', designations: 'Designations',
    payAccounts: 'Banks & cards (paid from / received in) — first one = company bank',
    moneyInTypes: 'Money received — what is it?', moneyOutTypes: 'Money paid out — what is it?',
  };

  function viewSettings() {
    const st = ui('settings');
    const items = [['profile', 'My profile'], ['guide', 'Rules & Guides']];
    if (canWrite()) items.push(['lists', 'Dropdown lists'], ['accsheet', 'Accountant sheet & sync'], ['duplicates', 'Duplicates', findDuplicates().length]);
    if (isAdmin()) items.push(['members', 'Members', S.users.length], ['company', 'Company'], ['attendance', 'Attendance'], ['notifications', 'Notifications'], ['import', 'Import data'], ['activity', 'Activity log'], ['fresh', 'Start fresh']);
    if (!items.some((i) => i[0] === st.tab)) st.tab = 'profile';
    let h = pageHead('Settings', '');
    h += tabs('settings', items, 'profile');

    if (st.tab === 'fresh') {
      h += '<div class="card"><div class="card-head"><h2>Start fresh — remove every entry</h2></div><div class="card-body">' +
        '<p>Removes <b>every entry</b>: client payments and site costs, office expenses, salary payments, advances, employee expenses, paid expenses, attendance, leaves and uploaded bill links — in the dashboard <b>and</b> in the accountant\'s sheet (Day Book, Salary Sheet, every expense / ledger tab — the header rows stay; the “Details of …” tabs are not touched).</p>' +
        '<p><b>Stays:</b> employees (name, designation, salary, joining date), clients (names and details), estimates, logins, sorting rules and guides.</p>' +
        '<p><b>First</b> a full copy of the office sheet and the accountant\'s sheet is saved in your Google Drive (named “BACKUP …”). If that copy cannot be made, nothing is removed.</p>' +
        '<p class="small muted">After this, every entry made in the dashboard goes to the client page, office expenses, salary slips, dashboard totals and the accountant\'s Day Book by itself.</p>' +
        '<button class="btn danger" data-act="start-fresh">' + icon('trash') + 'Remove every entry and start fresh</button></div></div>';
      h += '<div class="card" style="margin-top:16px"><div class="card-head"><h2>Salary &amp; expenses clear till a month — all employees</h2></div><div class="card-body">' +
        '<p>Sets <b>Account clear till</b> on every employee: salary, advances and expenses up to that month count as settled — nothing shows pending and nothing is carried on. Payments you enter for those months still show in Banks &amp; cards, the Day Book and the dashboard totals.</p>' +
        '<div class="filters" style="margin:0;align-items:flex-end"><label class="field" style="margin:0">Clear till (salary month)<input class="input" type="month" id="settle-month" value="2026-10"></label>' +
        '<button class="btn primary" data-act="settle-all">Set for all employees</button></div>' +
        '<p class="small muted" style="margin:8px 0 0">One employee different? Change it from Edit → Account clear till on their record. Clear the month there to undo.</p></div></div>';
      const withEst = rows('Clients').filter((c) => num(c.approvedAmount));
      h += '<div class="card" style="margin-top:16px"><div class="card-head"><h2>Clear client dues</h2></div><div class="card-body">' +
        '<p>Client dues = approved estimate − money received. This empties the <b>Approved estimate</b> of every client (' + withEst.length + ' clients, ' + inr(sum(withEst, 'approvedAmount')) + '), so dues show ₹0. Client names, details and the Estimates page stay. Add a client\'s approved amount again from Edit on their page.</p>' +
        '<button class="btn danger" data-act="clear-dues"' + (withEst.length ? '' : ' disabled') + '>' + icon('trash') + 'Clear approved estimates</button></div></div>';
    } else if (st.tab === 'guide') {
      h += guideHtml();
    } else if (st.tab === 'profile') {
      const u = S.user;
      h += '<div class="two-col"><div class="card"><div class="card-head"><h2>Profile</h2><a href="#/me">My account →</a></div><div class="card-body"><div class="breakdown">' +
        '<span class="muted">Name</span><span>' + esc(u.name) + '</span><span class="muted">Email</span><span>' + esc(u.email) + '</span>' +
        '<span class="muted">Designation</span><span>' + esc(u.designation) + '</span><span class="muted">Access</span><span>' + accessBadge(u) + '</span></div>' +
        '<p class="small muted" style="margin-bottom:0">Admin (CEO, COO, VP Sales, IT): everything · Accountant: accounts + own estimates · Viewer: read-only accounts · Staff: own estimates and attendance</p></div></div>' +
        '<div class="card"><div class="card-head"><h2>Change password</h2></div><div class="card-body">' + passwordForm(false) + '</div></div></div>';
    } else if (st.tab === 'lists') {
      h += '<p class="muted" style="margin-top:0">One item per line. These options appear in the dropdowns across the app.</p>';
      h += '<form id="lists-form"><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">' +
        Object.keys(LIST_LABELS).map((k) => '<div class="card"><div class="card-body"><label class="field">' + esc(LIST_LABELS[k]) +
          '<textarea class="input" name="' + k + '" rows="7">' + esc(list(k).join('\n')) + '</textarea></label></div></div>').join('') +
        '</div><div style="margin-top:16px"><button class="btn primary" type="submit">Save lists</button></div></form>';
    } else if (st.tab === 'members') {
      h += '<div class="filters" style="justify-content:flex-end"><button class="btn primary" data-act="member-add">' + icon('plus') + 'Add member</button></div>';
      h += '<div class="card">' + dataTable('members', [
        { k: 'name', l: 'Member', primary: true, f: (u) => '<div style="display:flex;gap:10px;align-items:center">' + avatar(u, 30) + '<div><b>' + esc(u.name) + '</b><div class="cell-sub">' + (u.linkWarning ? '<span class="neg">⚠ ' + esc(u.linkWarning) + '</span>' : u.linkedEmployee ? 'Sees salary of: ' + esc(u.linkedEmployee) : 'Not linked to an employee') + '</div></div></div>' },
        { k: 'email', l: 'Email', f: (u) => esc(u.email) + (u.phone ? '<div class="cell-sub">' + esc(u.phone) + '</div>' : '') },
        { k: 'role', l: 'Access', v: (u) => u.role + ' ' + (u.designation || ''), f: (u) => accessBadge(u) },
        { k: 'status', l: 'Status', f: (u) => statusBadge(u.status) + (u.mustChange ? '<div class="cell-sub">Must set password</div>' : '') },
        { k: 'lastLogin', l: 'Last login', f: (u) => esc(fmtStamp(u.lastLogin)) },
      ], S.users, {
        sort: { k: 'name', dir: 'asc' },
        actions: (u) => '<button class="btn ghost sm icon" title="Edit" data-act="member-edit" data-id="' + esc(u.id) + '">' + icon('edit') + '</button>' +
          (u.id === S.user.id ? '' : '<button class="btn ghost sm icon" title="Reset password" data-act="member-reset" data-id="' + esc(u.id) + '">' + icon('key') + '</button>'),
      }) + '</div>';
    } else if (st.tab === 'company') {
      const c = S.settings.company;
      const f = (k, l, hint, type) => '<label class="field">' + l + '<input class="input" name="' + k + '"' + (type ? ' type="' + type + '" step="any"' : '') + ' value="' + esc(c[k] === undefined ? '' : c[k]) + '">' + (hint ? '<span class="field-hint">' + hint + '</span>' : '') + '</label>';
      h += '<form id="company-form"><div class="two-col"><div class="card"><div class="card-head"><h2>Company</h2></div><div class="card-body" style="display:flex;flex-direction:column;gap:14px">' +
        f('name', 'Company name') + f('website', 'Website') + f('gstNo', 'GST No') + f('address', 'Address (printed on estimates)') + f('serviceArea', 'Service area') +
        f('logoUrl', 'Logo URL', 'Shown in the app and on estimates') + f('perKmRate', 'Default bike rate per km (₹)', 'Used for employee travel unless the employee has their own rate', 'number') + f('cycleDay', 'Salary month starts on day', 'e.g. 10 → October salary = 10 Oct to 9 Nov. 1 = calendar month.', 'number') +
        '</div></div><div class="card"><div class="card-head"><h2>Estimates</h2></div><div class="card-body" style="display:flex;flex-direction:column;gap:14px">' +
        f('bankName', 'Bank name') + f('bankAccount', 'Account no.') + f('bankIfsc', 'IFSC code') +
        f('estimatePrefix', 'Estimate number prefix', 'Number = prefix + month + day + counter, e.g. RFIUL1101227') + f('estimateValidDays', 'Valid for (days)', '', 'number') +
        '<label class="field">Last estimate counter<input class="input" name="estimateCounter" type="number" value="' + esc(S.settings.estimateCounter) + '"><span class="field-hint">The next estimate gets this + 1. Set it above the last number used on the old estimate page.</span></label>' +
        (S.settings.estimateTemplate ? '<button type="button" class="btn sm" data-act="tpl-reset" style="align-self:flex-start">Reset estimate template to default</button>' : '') +
        '</div></div></div><button class="btn primary" type="submit">Save</button></form>';
    } else if (st.tab === 'accsheet') {
      h += accSheetHtml();
    } else if (st.tab === 'notifications') {
      const n = S.settings.notifications || { events: {}, managers: [] };
      const EV = [
        ['late', 'Late check-in reminder', 'to the employee who came late'],
        ['leaveRequest', 'New leave request', 'to the approvers'],
        ['leaveDecision', 'Leave approved / rejected', 'to the employee'],
        ['salaryPaid', 'Salary paid', 'to that employee only, with the breakdown'],
        ['advance', 'Advance recorded', 'to that employee only'],
        ['expense', 'Expense added for an employee', 'to that employee only'],
        ['clientPayment', 'Payment received from a client', 'to the managers below'],
        ['estimateApproved', 'Estimate approved', 'to the managers below and whoever made it'],
      ];
      const apv = S.settings.leaveApprovers || [];
      h += '<form id="notif-form"><div class="two-col"><div class="card"><div class="card-head"><h2>Email notifications</h2></div><div class="card-body" style="display:flex;flex-direction:column;gap:12px">' +
        '<label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" name="email"' + (n.email ? ' checked' : '') + '> Send emails</label>' +
        EV.map((x) => '<label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" name="ev_' + x[0] + '"' + (n.events[x[0]] ? ' checked' : '') + ' style="margin-top:3px"><span>' + x[1] + '<div class="small muted">' + x[2] + '</div></span></label>').join('') +
        '<label class="field">Managers (get business emails)<textarea class="input" name="managers" rows="3">' + esc((n.managers || []).join('\n')) + '</textarea><span class="field-hint">One email per line</span></label>' +
        '<p class="small muted" style="margin:0">Emails are sent from the Google account that owns the Apps Script (Gmail limit: about 100 a day on a free account, 1,500 on Google Workspace).</p>' +
        '</div></div><div class="card"><div class="card-head"><h2>Leave approvers</h2></div><div class="card-body" style="display:flex;flex-direction:column;gap:10px">' +
        '<div id="apv-list">' + apv.map((a, i) => approverRow(a, i)).join('') + '</div><button type="button" class="btn sm" data-act="apv-add" style="align-self:flex-start">' + icon('plus') + 'Add approver</button>' +
        '<p class="small muted" style="margin:0">“Sales team only” approves requests from people whose designation contains “Sales”. Nobody can approve their own request.</p>' +
        '<div class="notice" style="margin-top:6px"><b>SMS &amp; WhatsApp:</b> these need a paid provider account (for example WhatsApp Business Cloud API or an Indian SMS gateway such as MSG91). Once you have one, share the details and they can be added next to email.</div>' +
        '</div></div></div><button class="btn primary" type="submit">Save</button></form>';
    } else if (st.tab === 'duplicates') {
      h += duplicatesHtml();
    } else if (st.tab === 'attendance') {
      const a = S.settings.attendance;
      h += '<form id="att-form"><div class="two-col"><div class="card"><div class="card-head"><h2>Office network</h2></div><div class="card-body" style="display:flex;flex-direction:column;gap:14px">' +
        '<label class="field">Allowed office IP prefixes<textarea class="input" name="ipPrefixes" rows="4">' + esc(a.ipPrefixes.join('\n')) + '</textarea>' +
        '<span class="field-hint">One per line. For IPv6 use the first 4 groups (the office network), e.g. 2406:b400:71:93ee — each device in the office gets its own address inside it. For IPv4 use the full public IP.</span></label>' +
        '<button type="button" class="btn" data-act="att-net" style="align-self:flex-start">Add the network I am on now</button>' +
        '<label class="field">Office start time<input class="input" type="time" name="startTime" value="' + esc(a.startTime) + '"><span class="field-hint">Check-in after this time is marked Late</span></label>' +
        '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="autoMark"' + (a.autoMark ? ' checked' : '') + '> Mark attendance automatically when someone opens the dashboard in the office</label>' +
        '</div></div><div class="card"><div class="card-head"><h2>Office location (optional)</h2></div><div class="card-body" style="display:flex;flex-direction:column;gap:14px">' +
        '<p class="muted" style="margin:0">Backup for days the office internet is down: allow check-in by phone location within a radius of the office. G-12, Express Green Plaza, Sector 1, Vaishali.</p>' +
        '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="geoEnabled"' + (a.geo.enabled ? ' checked' : '') + '> Allow check-in by location</label>' +
        '<div class="form-grid"><label class="field">Latitude<input class="input" name="lat" value="' + esc(a.geo.lat) + '"></label><label class="field">Longitude<input class="input" name="lng" value="' + esc(a.geo.lng) + '"></label></div>' +
        '<label class="field">Radius (metres)<input class="input" type="number" name="radius" value="' + esc(a.geo.radius) + '"></label>' +
        '<button type="button" class="btn" data-act="att-here" style="align-self:flex-start">Use my current location (stand in the office)</button>' +
        '</div></div></div><button class="btn primary" type="submit">Save</button></form>';
    } else if (st.tab === 'import') {
      const imps = S.settings.imports || [];
      h += '<div class="two-col"><div class="card"><div class="card-head"><h2>Import from a file</h2></div><div class="card-body">' +
        '<p class="muted" style="margin-top:0">Choose an Urbane Living import file (<code>.json</code>). You will see what it contains before anything is saved. Every imported row is tagged, so the whole import can be undone.</p>' +
        '<input class="input" type="file" accept=".json,application/json" id="import-file" style="height:auto;padding:8px">' +
        '<div id="import-preview" style="margin-top:14px"></div></div></div>' +
        '<div class="card"><div class="card-head"><h2>Past imports</h2></div><div class="card-body">' +
        (imps.length ? imps.map((i) => '<div style="padding:10px 0;border-bottom:1px solid var(--border)"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>' + esc(i.tag) + '</b>' +
          (i.undone ? '<span class="badge">Undone</span>' : '<button class="btn sm danger" data-act="import-undo" data-id="' + esc(i.tag) + '">Undo</button>') + '</div>' +
          '<div class="small muted">' + esc(fmtStamp(i.at)) + ' by ' + esc(userName(i.by)) + (i.source ? ' · ' + esc(i.source) : '') + '</div>' +
          '<div class="small">' + Object.keys(i.counts || {}).filter((k) => i.counts[k]).map((k) => esc(k) + ' ' + i.counts[k]).join(' · ') + '</div></div>').join('')
          : '<div class="empty">No imports yet</div>') + '</div></div></div>';
    } else if (st.tab === 'activity') {
      h += '<div class="card" id="activity"><div class="loading" style="min-height:160px"><div class="spinner"></div></div></div>';
    }
    return h;
  }
  viewSettings.after = function () {
    const st = ui('settings');
    if (st.tab === 'profile') bindPasswordForm();
    if (st.tab === 'lists') {
      $('#lists-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const lists = {};
        Object.keys(LIST_LABELS).forEach((k) => { lists[k] = e.target.elements[k].value.split('\n').map((x) => x.trim()).filter(Boolean); });
        try {
          const r = await api('saveSettings', { settings: { lists: lists } });
          S.settings = r.settings;
          toast('Lists saved');
        } catch (ex) { toast(ex.message, true); }
      });
    }
    if (st.tab === 'company') {
      $('#company-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const fd = e.target.elements;
          const company = {};
          ['name', 'website', 'gstNo', 'address', 'serviceArea', 'logoUrl', 'perKmRate', 'cycleDay', 'bankName', 'bankAccount', 'bankIfsc', 'estimatePrefix', 'estimateValidDays'].forEach((k) => { company[k] = fd[k].value; });
          const r = await api('saveSettings', { settings: { company: company, estimateCounter: fd.estimateCounter.value } });
          S.settings = r.settings;
          toast('Company settings saved');
        } catch (ex) { toast(ex.message, true); }
      });
    }
    if (st.tab === 'accsheet') bindAccSheet();
    if (st.tab === 'notifications') {
      $('#notif-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = e.target.elements;
        const events = {};
        Object.keys(S.settings.notifications.events).forEach((k) => { events[k] = !!(fd['ev_' + k] && fd['ev_' + k].checked); });
        const approvers = $$('#apv-list [data-apv]').map((r) => ({ email: $('select[name=apv_email]', r).value, scope: $('select[name=apv_scope]', r).value })).filter((a) => a.email);
        try {
          const r = await api('saveSettings', { settings: { notifications: { email: fd.email.checked, events: events, managers: fd.managers.value.split('\n').map((x) => x.trim()).filter(Boolean) }, leaveApprovers: approvers } });
          S.settings = r.settings;
          toast('Notification settings saved');
        } catch (ex) { toast(ex.message, true); }
      });
    }
    if (st.tab === 'attendance') {
      $('#att-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = e.target.elements;
        try {
          const r = await api('saveSettings', { settings: { attendance: {
            ipPrefixes: fd.ipPrefixes.value.split('\n').map((x) => x.trim()).filter(Boolean), startTime: fd.startTime.value, autoMark: fd.autoMark.checked,
            geo: { enabled: fd.geoEnabled.checked, lat: fd.lat.value, lng: fd.lng.value, radius: fd.radius.value },
          } } });
          S.settings = r.settings;
          toast('Attendance settings saved');
        } catch (ex) { toast(ex.message, true); }
      });
    }
    if (st.tab === 'import') {
      $('#import-file').addEventListener('change', (e) => {
        const f = e.target.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = () => {
          let d;
          try { d = JSON.parse(rd.result); } catch (err) { $('#import-preview').innerHTML = '<div class="form-error">This file is not valid JSON.</div>'; return; }
          if (!d || d.format !== 'account-master-import') { $('#import-preview').innerHTML = '<div class="form-error">This is not an Urbane Living import file.</div>'; return; }
          S.pendingImport = d;
          const rows = [
            ['Employees (added or updated)', (d.employees || []).length, ''],
            ['Clients', (d.clients || []).length, sum(d.clients || [], 'approvedAmount') ? 'Approved ' + inr(sum(d.clients || [], 'approvedAmount')) : ''],
            ['Client payments', (d.ClientPayments || []).length, inr(sum(d.ClientPayments || [], 'amount'))],
            ['Site labour / material', (d.ClientWork || []).length, inr(sum(d.ClientWork || [], 'amount'))],
            ['Office expenses', (d.OfficeExpenses || []).length, inr(sum(d.OfficeExpenses || [], 'amount'))],
            ['Salary advances', (d.SalaryAdvances || []).length, inr(sum(d.SalaryAdvances || [], 'amount'))],
            ['Salary payments', (d.SalaryPayments || []).length, inr(sum(d.SalaryPayments || [], 'paidAmount'))],
            ['Money in (not clients)', (d.MoneyIn || []).length, inr(sum(d.MoneyIn || [], 'amount'))],
            ['Money out (not costs)', (d.MoneyOut || []).length, inr(sum(d.MoneyOut || [], 'amount'))],
            ['Paid expenses', (d.ExpensePayments || []).length, inr(sum(d.ExpensePayments || [], 'amount'))],
          ].filter((r) => r[1]);
          $('#import-preview').innerHTML = '<div class="small muted">' + esc(d.source || '') + '</div><div class="breakdown" style="margin:10px 0 14px">' +
            rows.map((r) => '<span>' + esc(r[0]) + ' <span class="muted">(' + r[1] + ')</span></span><span class="num">' + r[2] + '</span>').join('') + '</div>' +
            '<button class="btn primary" data-act="import-run">Import ' + esc(d.tag) + '</button>';
        };
        rd.readAsText(f);
      });
    }
    if (st.tab === 'activity') {
      api('audit', { limit: 300 }).then((r) => {
        const el = $('#activity');
        if (!el) return;
        el.innerHTML = dataTable('activity', [
          { k: 'timestamp', l: 'When', f: (x) => esc(fmtStamp(x.timestamp)) },
          { k: 'user', l: 'Who', primary: true, f: (x) => esc(userName(x.user)) },
          { k: 'action', l: 'Action', f: (x) => '<span class="badge">' + esc(x.action) + '</span> ' + esc(x.table) },
          { k: 'details', l: 'Details', f: (x) => '<span class="small">' + esc(x.details) + '</span>' },
        ], r.rows.map((x, i) => Object.assign({ id: String(i) }, x)), { empty: 'No activity yet' });
      }).catch((e) => toast(e.message, true));
    }
  };

  function openMember(u) {
    const isNew = !u;
    u = u || { role: 'Accountant', status: 'Active' };
    const opt = (arr, v) => arr.map((o) => '<option' + (o === v ? ' selected' : '') + '>' + o + '</option>').join('');
    const body = '<div class="form-grid">' +
      '<label class="field">Name <input class="input" name="name" value="' + esc(u.name || '') + '"></label>' +
      (() => {
        const opts = list('designations').slice();
        if (u.designation && !opts.includes(u.designation)) opts.push(u.designation);
        return '<label class="field">Designation<select class="input" name="designation" data-list="designations" data-label="Designation"><option value="">—</option>' +
          opts.map((d) => '<option' + (d === u.designation ? ' selected' : '') + '>' + esc(d) + '</option>').join('') + '<option value="__new__">+ Add new…</option></select>' +
          '<span class="field-hint">Shown under their name everywhere. Also updates their linked employee.</span></label>';
      })() +
      '<label class="field">Email (login ID)<input class="input" type="email" name="email" value="' + esc(u.email || '') + '"></label>' +
      '<label class="field">Mobile<input class="input" type="tel" name="phone" value="' + esc(u.phone || '') + '"></label>' +
      '<label class="field">Access<select class="input" name="role">' + opt(['Admin', 'Accountant', 'Viewer', 'Staff'], u.role) + '</select></label>' +
      '<label class="field">Status<select class="input" name="status">' + opt(['Active', 'Inactive'], u.status) + '</select></label>' +
      '<label class="field full">Linked employee<select class="input" name="employeeId"><option value="">Automatic (same email or name)</option>' +
        rows('Employees').slice().sort((a, b) => a.name.localeCompare(b.name)).map((e) => '<option value="' + esc(e.id) + '"' + (e.id === u.employeeId ? ' selected' : '') + '>' + esc(e.name + (e.designation ? ' · ' + e.designation : '')) + '</option>').join('') +
        '</select><span class="field-hint">Their salary, advances and expenses show on their own “My account” page</span></label>' +
      (isNew ? '<label class="field full">One-time password<input class="input" name="password" type="text" autocomplete="off" value="' + esc(tempPassword()) + '"><span class="field-hint">They must set their own password at first login.</span></label>' + '<label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" name="sendEmail" checked> Email the login ID and this password to the member</label>' : '') +
      '</div>';
    openModal(isNew ? 'Add member' : 'Edit member', body, {
      submit: isNew ? 'Add member' : 'Save changes',
      onSubmit: async (form) => {
        const rec = { id: u.id, name: form.name.value, designation: form.designation.value, email: form.email.value, phone: form.phone.value, role: form.role.value, status: form.status.value, employeeId: form.employeeId.value };
        const r = await api('saveUser', { record: rec, password: isNew ? form.password.value : '', sendEmail: isNew && form.sendEmail.checked });
        await loadAll();
        if (!isNew) toast('Member updated');
        else if (form.sendEmail.checked && !('emailed' in r)) toast('Member added. ' + 'Apps Script is not updated yet, so no email was sent — in Apps Script: Deploy → Manage deployments → ✏️ → Version: New version → Deploy', true);
        else if (r.emailed) toast('Member added — login details emailed to ' + rec.email);
        else if (form.sendEmail.checked) toast('Member added, but the email failed: ' + (r.emailError || 'unknown error') + '. Share the password yourself.', true);
        else toast('Member added');
        renderPage();
      },
    });
  }

  function openReset(u) {
    openModal('Reset password · ' + u.name, '<label class="field">New one-time password<input class="input" name="password" type="text" autocomplete="off" value="' + esc(tempPassword()) + '"><span class="field-hint">The member will be logged out and must set their own password at next login.</span></label>' + '<label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" name="sendEmail" checked> Email the login ID and this password to ' + esc(u.email) + '</label>', {
      submit: 'Reset password',
      onSubmit: async (form) => {
        const r = await api('resetPassword', { id: u.id, password: form.password.value, sendEmail: form.sendEmail.checked });
        await loadAll();
        if (form.sendEmail.checked && !('emailed' in r)) toast('Password reset. ' + 'Apps Script is not updated yet, so no email was sent — in Apps Script: Deploy → Manage deployments → ✏️ → Version: New version → Deploy', true);
        else if (r.emailed) toast('Password reset — emailed to ' + u.email);
        else if (form.sendEmail.checked) toast('Password reset, but the email failed: ' + (r.emailError || 'unknown error') + '. Share the password with ' + u.name + ' yourself.', true);
        else toast('Password reset — share the new password with ' + u.name);
        renderPage();
      },
    });
  }

  function tempPassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const a = new Uint32Array(8);
    crypto.getRandomValues(a);
    return 'UL@' + Array.from(a, (x) => chars[x % chars.length]).join('');
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) {
      if (e.target.closest('.nav a')) $('.shell') && $('.shell').classList.remove('nav-open');
      return;
    }
    const act = el.dataset.act;
    if (act === 'modal-bg' && e.target !== el) return;
    switch (act) {
      case 'modal-bg':
      case 'modal-close': closeModal(); break;
      case 'nav-open': $('.shell').classList.add('nav-open'); break;
      case 'nav-close': $('.shell').classList.remove('nav-open'); break;
      case 'logout':
        if (S.attendanceToday && S.ips && S.ips.list.some(ipAllowed)) {
          await Promise.race([markAttendance('out').catch(() => null), new Promise((res) => setTimeout(res, 3000))]);
        }
        try { await api('logout'); } catch (err) { /* already logged out */ }
        clearSession();
        render();
        break;
      case 'theme': {
        const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        const next = cur === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        store.set('am_theme', next);
        break;
      }
      case 'reload':
        try { await loadAll(); toast('Data refreshed'); renderPage(); } catch (err) { toast(err.message, true); }
        break;
      case 'tab': ui(el.dataset.page).tab = el.dataset.tab; renderPage(); break;
      case 'acc-tab': ui('accounts').acc = el.dataset.acc; renderPage(); break;
      case 'acc-open': {
        const acc = ui('accounts').acc;
        const d = $('#acc-open-date').value, a = $('#acc-open-amt').value;
        const all = Object.assign({}, (S.settings || {}).accountOpening || {}, { [acc]: { date: d, amount: Number(a) || 0 } });
        el.disabled = true;
        try { const r = await api('saveSettings', { settings: { accountOpening: all } }); S.settings = r.settings; if (!S.settings.accountOpening) throw new Error('Paste the latest Code.gs and deploy a New version first'); toast('Opening balance saved'); renderPage(); }
        catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'sal-add': case 'sal-del': {
        const emp = byId('Employees', el.dataset.id);
        let h = salaryHist(emp);
        if (el.dataset.act === 'sal-add') {
          const from = $('#sal-from').value, amt = Number($('#sal-amt').value);
          if (from && !/^\d{4}-\d{2}$/.test(from)) { toast('Choose the month the new salary starts', true); break; }
          if (!(amt > 0)) { toast('Write the new monthly salary', true); break; }
          if (!h.length) h.push({ from: '', salary: num(emp.monthlySalary) }); // the salary till now
          h = h.filter((x) => x.from !== from).concat([{ from: from, salary: amt }]);
        } else {
          if (!confirm('Remove this salary line?')) break;
          h = h.filter((x, i) => i !== Number(el.dataset.i));
        }
        h.sort((a, b) => a.from.localeCompare(b.from));
        const rec = Object.assign({}, emp, { salaryHistory: h.length ? JSON.stringify(h) : '' });
        rec.monthlySalary = h.length ? salaryAt(rec, cycleOf(today())) : num(emp.monthlySalary);
        el.disabled = true;
        try { await saveRecord('Employees', rec); toast('Salary saved'); renderPage(); }
        catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'page': {
        S.ui.pg = S.ui.pg || {};
        S.ui.pg[el.dataset.id] = Number(el.dataset.p) || 1;
        renderPage();
        const t = $('#page .pager'); if (t) t.closest('.card, #page').scrollIntoView({ block: 'start' });
        break;
      }
      case 'sort': {
        S.ui.pg = {};
        S.ui.sort = S.ui.sort || {};
        const cur = S.ui.sort[el.dataset.id];
        S.ui.sort[el.dataset.id] = { k: el.dataset.k, dir: cur && cur.k === el.dataset.k && cur.dir === 'asc' ? 'desc' : 'asc' };
        renderPage();
        break;
      }
      case 'add': openForm(el.dataset.t, null, el.dataset.presets ? JSON.parse(el.dataset.presets) : null); break;
      case 'edit': e.stopPropagation(); openForm(el.dataset.t, byId(el.dataset.t, el.dataset.id)); break;
      case 'del': e.stopPropagation(); deleteRecord(el.dataset.t, el.dataset.id); break;
      case 'pay': e.stopPropagation(); e.preventDefault(); openSalaryPay(el.dataset.id, el.dataset.month); break;
      case 'open-client': if (!e.target.closest('button, a')) location.hash = '#/clients/' + encodeURIComponent(el.dataset.id); break;
      case 'open-emp': if (!e.target.closest('button, a')) location.hash = '#/employees/' + encodeURIComponent(el.dataset.id); break;
      case 'emp-month': ui('employee').month = el.dataset.id; renderPage(); window.scrollTo(0, 0); break;
      case 'csv': exportCsv(el.dataset.id); break;
      case 'open-sheet-tab': e.preventDefault(); location.hash = '#/sheet'; loadSheetTab(el.dataset.id); break;
      case 'sheet-tab': ui('sheet').q = ''; loadSheetTab(el.dataset.id); break;
      case 'sheet-reload': loadSheetTab(S.sheet && S.sheet.name); break;
      case 'sheet-only-new': e.preventDefault(); ui('sheet').onlyNew = ui('sheet').onlyNew ? '' : '1'; S.ui.pg = {}; renderPage(); break;
      case 'sheet-add': openSheetRow(0); break;
      case 'sheet-edit': openSheetRow(Number(el.dataset.id)); break;
      case 'sheet-del': deleteSheetRow(Number(el.dataset.id)); break;
      case 'sheet-addcol': openAddColumn(); break;
      case 'sheet-hide': {
        const name = S.sheet.name;
        const cur = S.settings.hiddenTabs || [];
        const next = cur.includes(name) ? cur.filter((t) => t !== name) : cur.concat([name]);
        try { const r = await api('setHiddenTabs', { tabs: next }); S.settings = r.settings; toast(next.includes(name) ? 'Tab hidden from Accountants and Viewers' : 'Tab visible to everyone'); renderPage(); } catch (err) { toast(err.message, true); }
        break;
      }
      case 'import-run': {
        if (!S.pendingImport || !confirm('Import ' + S.pendingImport.tag + ' into the Google Sheet?')) break;
        el.disabled = true; el.textContent = 'Importing… (can take a minute)';
        try {
          const r = await api('importBatch', { data: S.pendingImport });
          S.pendingImport = null;
          await loadAll();
          toast('Imported: ' + Object.keys(r.counts).filter((k) => r.counts[k]).map((k) => k + ' ' + r.counts[k]).join(', '));
          renderPage();
        } catch (err) { toast(err.message, true); el.disabled = false; el.textContent = 'Import'; }
        break;
      }
      case 'import-undo': {
        {
          // say how many entries go, and ask for the word UNDO when it is more than a few, so a big import is not removed by a stray click
          const mark = '[import:' + el.dataset.id + ']';
          const hit = ['MoneyIn', 'MoneyOut', 'OfficeExpenses', 'ClientPayments', 'ClientWork', 'SalaryAdvances', 'SalaryPayments', 'ExpensePayments'].map((t) => [t, rows(t).filter((x) => Object.values(x).some((v) => String(v || '').includes(mark))).length]).filter((x) => x[1]);
          const n = hit.reduce((a2, x) => a2 + x[1], 0);
          const msg = 'Undo import ' + el.dataset.id + '?\n\n' + (n ? n + ' entries will be DELETED (' + hit.map((x) => x[0] + ' ' + x[1]).join(', ') + '), and their Day Book lines too.' : 'All rows it added will be deleted from the sheet.');
          if (n > 5) { if (String(prompt(msg + '\n\nType UNDO to confirm:') || '').trim().toUpperCase() !== 'UNDO') break; } else if (!confirm(msg)) break;
        }
        el.disabled = true;
        try { const r = await api('undoImport', { tag: el.dataset.id }); await loadAll(); toast('Undone: ' + Object.keys(r.counts).filter((k) => r.counts[k]).map((k) => k + ' ' + r.counts[k]).join(', ')); renderPage(); } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'emp-link': openEmployeeLink(); break;
      case 'emp-unlink': unlinkEmployees(); break;
      case 'emp-sync':
        el.disabled = true;
        syncEmployees(false).catch((err) => toast(err.message, true)).finally(() => { el.disabled = false; });
        break;
      case 'print': window.print(); break;
      case 'open-est': if (!e.target.closest('button, a')) location.hash = '#/estimates/' + encodeURIComponent(el.dataset.id); break;
      case 'est-op': estOp(el.dataset.op, Number(el.dataset.s), Number(el.dataset.i)); break;
      case 'est-edit': S.est.editing = true; S.est.newLogs = ['Started Editing']; toast('Edit Mode ON'); renderPage(); break;
      case 'est-canceledit': S.est.editing = false; renderPage(); break;
      case 'est-blank': e.preventDefault(); newBlankEstimate(); break;
      case 'est-saved': openSaved(); break;
      case 'est-saved-tab': ui('estSaved').tab = el.dataset.id; ui('estSaved').q = ''; refreshSaved(); break;
      case 'est-saved-refresh':
        el.disabled = true;
        try { const r = await api('estimatesList'); S.estimates = r.estimates; refreshSaved(); } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      case 'est-saved-open': closeModal(); S.est = null; S.estError = null; location.hash = '#/estimates/' + encodeURIComponent(el.dataset.id); break;
      case 'est-saved-del': {
        const r0 = (S.estimates || []).find((x) => x.id === el.dataset.id);
        if (!r0 || !confirm('Delete ' + r0.estimateNo + (r0.version > 1 ? ' V' + (r0.version - 1) : ' (original)') + '?')) break;
        try {
          const r = await api('estimateDelete', { id: r0.id });
          S.estimates = r.estimates;
          if (S.est && S.est.id === r0.id) { S.est.id = ''; }
          toast(r0.version > 1 ? 'Deleted Updated version' : 'Deleted Original');
          refreshSaved();
        } catch (err) { toast(err.message, true); }
        break;
      }
      case 'est-save': estSave(el.dataset.mode, el); break;
      case 'est-print': estPrint(); break;
      case 'est-del':
        if (!confirm('Delete ' + S.est.estimateNo + (S.est.version > 1 ? ' V' + S.est.version : ' (original)') + '? Other versions stay.')) break;
        try { const r = await api('estimateDelete', { id: S.est.id }); S.estimates = r.estimates; S.est = null; toast('Deleted'); location.hash = '#/estimates'; } catch (err) { toast(err.message, true); }
        break;
      case 'est-client':
        e.preventDefault();
        if (!confirm('Create a client from ' + S.est.estimateNo + ' with approved amount ' + inr(estGrand(S.est)) + '?')) break;
        try {
          const r = await api('estimateToClient', { estimateNo: S.est.estimateNo });
          S.estimates = r.estimates;
          (S.data.Clients || (S.data.Clients = [])).push(r.client);
          S.est.clientId = r.client.id;
          S.est.status = 'Approved';
          toast('Client ' + r.client.name + ' created');
          renderPage();
        } catch (err) { toast(err.message, true); }
        break;
      case 'est-template':
        e.preventDefault();
        if (!confirm('Make this estimate the starting template for every new estimate? (Amounts are cleared.)')) break;
        try {
          const tpl = { sections: clone(S.est.sections).map((x) => ({ title: x.title, items: x.items.map((i) => Object.assign(i, { amount: '' })) })), specs: clone(S.est.specs), terms: clone(S.est.terms) };
          const r = await api('saveSettings', { settings: { estimateTemplate: tpl } });
          S.settings = r.settings;
          toast('Template saved');
        } catch (err) { toast(err.message, true); }
        break;
      case 'dup-run': runDuplicates(el); break;
      case 'leave-new': openLeaveForm(); break;
      case 'daybook-sync': el.disabled = true; await runDayBookSync(true); renderPage(); break;
      case 'daybook-preview': {
        el.disabled = true;
        try {
          const r = await api('dayBookPreview');
          const box = $('#daybook-preview');
          box.innerHTML = '<div class="card" style="margin-top:16px"><div class="card-head"><h2>Preview — where each Day Book line goes</h2></div><div class="card-body">' + dataTable('db-preview', [
            { k: 'row', l: 'Row', v: (x) => x.row, f: (x) => String(x.row) },
            { k: 'date', l: 'Date', f: (x) => esc(fmtDate(x.date)) },
            { k: 'narration', l: 'Narration / Remarks', primary: true, f: (x) => esc(x.narration) + '<div class="cell-sub">' + esc(x.remarks) + '</div>' },
            { k: 'amt', l: 'Amount', r: true, v: (x) => x.cr || x.dr, f: (x) => (x.cr ? '<span class="pos">+' + inr(x.cr) + '</span>' : inr(x.dr)) },
            { k: 'kind', l: 'Goes to', f: (x) => '<span class="badge' + (x.kind === 'ignore' ? '' : ' accent') + '">' + esc(KIND_LABEL[x.kind] || x.kind) + '</span><div class="cell-sub">' + esc(x.target) + (x.costType ? ' · ' + esc(x.costType) : '') + '</div>' },
          ], r.rows.slice().reverse(), { name: 'Day Book preview' }) + '</div></div>';
          box.scrollIntoView({ behavior: 'smooth' });
        } catch (err) { toast(err.message, true); }
        el.disabled = false;
        break;
      }
      case 'rule-add': $('#rules-body').insertAdjacentHTML('afterbegin', ruleRow()); break;
      case 'rule-del': el.closest('[data-rule]').remove(); break;
      case 'rule-up': { const tr = el.closest('[data-rule]'); if (tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling); break; }
      case 'rule-reset':
        if (!confirm('Replace your rules with the default rules?')) break;
        try { const r = await api('saveSettings', { settings: { dayBookRules: null } }); S.settings = r.settings; toast('Default rules restored'); renderPage(); } catch (err) { toast(err.message, true); }
        break;
      case 'rule-save':
        el.disabled = true;
        try {
          const r = await api('saveSettings', { settings: { dayBookRules: collectRules() } });
          S.settings = r.settings;
          toast('Rules saved — press Sync now to re-sort changed lines');
        } catch (err) { toast(err.message, true); }
        el.disabled = false;
        break;
      case 'mirror-sync':
        if (!confirm('Write every dashboard entry (not the imported ones) to the accountant’s sheet?')) break;
        el.disabled = true;
        try { const r = await api('mirrorSyncAll'); toast(r.synced + ' entries written to the accountant’s sheet'); } catch (err) { toast(err.message, true); }
        el.disabled = false;
        break;
      case 'apv-add': $('#apv-list').insertAdjacentHTML('beforeend', approverRow({ email: '', scope: 'all' })); break;
      case 'apv-del': el.closest('[data-apv]').remove(); break;
      case 'leave-cancel':
        e.preventDefault();
        if (!confirm('Cancel this leave request?')) break;
        try { const r = await api('leaveCancel', { id: el.dataset.id }); S.leaves = r.leaves; toast('Request cancelled'); renderPage(); } catch (err) { toast(err.message, true); }
        break;
      case 'leave-decide': {
        const d = el.dataset.d;
        const note = d === 'Rejected' ? prompt('Reason for rejecting (sent to the employee):') : '';
        if (note === null) break;
        el.disabled = true;
        try { const r = await api('leaveDecide', { id: el.dataset.id, decision: d, note: note || '' }); S.leaves = r.leaves; S.attRows = {}; toast('Leave ' + d.toLowerCase()); renderPage(); } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'guide-lang': store.set('am_lang', el.dataset.id); renderPage(); break;
      case 'guide-open': e.preventDefault(); ui('guide').open = el.dataset.id; renderPage(); window.scrollTo(0, 0); break;
      case 'guide-edit': openGuideEditor(el.dataset.id); break;
      case 'guide-starter': e.preventDefault(); openGuideEditor('', clone(window.UL_GUIDE_TEMPLATES[Number(el.dataset.id)])); break;
      case 'guide-del':
        if (!confirm('Delete this rule / guide?')) break;
        try { const r = await api('guideDelete', { id: el.dataset.id }); S.guides = r.guides; ui('guide').open = ''; toast('Deleted'); renderPage(); } catch (err) { toast(err.message, true); }
        break;
      case 'ge-add': $('#ge-steps').insertAdjacentHTML('beforeend', stepEditor({}, $$('#ge-steps [data-step]').length)); renumberSteps(); break;
      case 'ge-remove': if (confirm('Remove this step?')) { el.closest('[data-step]').remove(); renumberSteps(); } break;
      case 'ge-up': { const c = el.closest('[data-step]'); if (c.previousElementSibling) c.parentNode.insertBefore(c, c.previousElementSibling); renumberSteps(); break; }
      case 'ge-down': { const c = el.closest('[data-step]'); if (c.nextElementSibling) c.parentNode.insertBefore(c.nextElementSibling, c); renumberSteps(); break; }
      case 'guide-reset': store.del('am_guide_' + el.dataset.id); renderPage(); break;
      case 'guide-print': document.body.classList.add('print-guide'); window.print(); setTimeout(() => document.body.classList.remove('print-guide'), 500); break;
      case 'doc-view': e.preventDefault(); viewDoc(el.dataset.id); break;
      case 'doc-upload': uploadDocs(el.closest('[data-doc-form]')); break;
      case 'pay-month-auto': e.preventDefault(); await movePayMonth(el.dataset.ref, ''); break;
      case 'doubt': {
        e.stopPropagation();
        const k = el.dataset.key;
        const cur = (S.doubts || {})[k], auto = (S.autoDoubts || {})[k];
        let note;
        if (cur && cur.note !== '✓') note = confirm('Checked? Clear ❓ for this entry.\n\n' + cur.note) ? (auto ? '✓' : '') : null;
        else if (!cur && auto) note = confirm('Found by the dashboard:\n' + auto + '\n\nOK = checked, clear the ❓ · Cancel = keep it') ? '✓' : null;
        else note = prompt('❓ What is unclear about this entry?', 'Check this entry') || null;
        if (note === null) break;
        try {
          const r = await api('setDoubt', { key: k, note: note });
          S.doubts = r.doubts || {};
          toast(note && note !== '✓' ? '❓ Marked to check' : '❓ Cleared'); renderPage();
        } catch (err) { toast(/Unknown action/.test(err.message) ? 'Paste the latest Code.gs and deploy a New version first' : err.message, true); }
        break;
      }
      case 'start-fresh': {
        const typed = prompt('This removes EVERY entry in the dashboard and the accountant\'s sheet (a backup copy is saved in Drive first).\n\nType DELETE ALL to confirm:');
        if (typed === null) break;
        if (typed.trim().toUpperCase() !== 'DELETE ALL') { toast('Not confirmed — nothing was removed', true); break; }
        el.disabled = true; toast('Saving the backup copy and removing the entries… (about a minute)');
        try {
          const r = await api('startFresh', { confirm: typed });
          await loadAll();
          alert('Done — every entry is removed.\n\nBackup in your Google Drive:\n' + (r.backups || []).join('\n') + '\n\nCleared in the sheet: ' + (r.cleared || []).join(', '));
          location.hash = '#/dashboard'; renderPage();
        } catch (err) { toast(/Unknown action/.test(err.message) ? 'Paste the latest Code.gs and deploy a New version first' : err.message, true); el.disabled = false; }
        break;
      }
      case 'settle-all': {
        const mth = $('#settle-month').value;
        if (!/^\d{4}-\d{2}$/.test(mth)) { toast('Choose the month', true); break; }
        const todo = rows('Employees').filter((x) => x.settledTill !== mth);
        if (!confirm('Salary and expenses of every employee clear till ' + fmtMonth(mth) + '? (' + todo.length + ' employees)')) break;
        el.disabled = true;
        try {
          for (const x of todo) await saveRecord('Employees', Object.assign({}, x, { settledTill: mth }));
          toast('Clear till ' + fmtMonth(mth) + ' set for ' + todo.length + ' employees'); renderPage();
        } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'clear-dues': {
        const list0 = rows('Clients').filter((c) => num(c.approvedAmount));
        if (!list0.length || !confirm('Empty the approved estimate of ' + list0.length + ' clients? Client dues will show ₹0.')) break;
        el.disabled = true;
        try {
          for (const c of list0) await saveRecord('Clients', Object.assign({}, c, { approvedAmount: '' }));
          toast('Approved estimates cleared — client dues are ₹0'); renderPage();
        } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'ignore-tab': {
        if (!confirm('Remove this sheet-tab copy? Your dashboard entry stays; the Google Sheet is not changed.')) break;
        el.disabled = true;
        try { await api('ignoreTabLine', { id: el.dataset.id }); await loadAll(); toast('Sheet copy removed — your entry is kept'); renderPage(); }
        catch (err) { toast(/Unknown action/.test(err.message) ? 'Paste the latest Code.gs and deploy a New version first' : err.message, true); el.disabled = false; }
        break;
      }
      case 'doc-decide': {
        const note = el.dataset.d === 'Rejected' ? prompt('Why is it rejected? (the person who uploaded it gets this note)') : '';
        if (note === null) break;
        el.disabled = true;
        try {
          const r = await api('docDecide', { id: el.dataset.id, decision: el.dataset.d, note: note || '' });
          const key = el.dataset.key;
          if (key && S.docs[key]) S.docs[key] = S.docs[key].map((x) => (x.id === r.doc.id ? r.doc : x));
          S.pendingApprovals = r.pending || [];
          toast(el.dataset.d + ' — ' + userName(r.doc.createdBy) + ' gets an email');
          renderShell(); renderPage();
        } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'doc-del': {
        const key = el.dataset.key;
        const d = (S.docs[key] || []).find((x) => x.id === el.dataset.id);
        if (!d || !confirm('Delete ' + d.name + '?')) break;
        try { await api('docDelete', { id: d.id }); S.docs[key] = S.docs[key].filter((x) => x.id !== d.id); toast('File deleted'); refreshDocs(key); } catch (err) { toast(err.message, true); }
        break;
      }
      case 'est-files': e.preventDefault(); openEstimateFiles(); break;
      case 'est-link': e.preventDefault(); openLinkClient(); break;
      case 'client-link-est': {
        const no = $('#link-est').value;
        if (!no) { toast('Choose an estimate', true); break; }
        try {
          const r = await api('estimateLinkClient', { estimateNo: no, clientId: el.dataset.id });
          S.estimates = r.estimates;
          const i = rows('Clients').findIndex((c) => c.id === r.client.id);
          if (i >= 0) S.data.Clients[i] = r.client;
          delete S.docs['c:' + el.dataset.id];
          toast(no + ' linked');
          renderPage();
        } catch (err) { toast(err.message, true); }
        break;
      }
      case 'go-dups': ui('settings').tab = 'duplicates'; break;
      case 'est-firebase': e.preventDefault(); openFirebaseImport(); break;
      case 'photo-remove': if (confirm('Remove your photo?')) { try { await savePhoto(''); toast('Photo removed'); } catch (err) { toast(err.message, true); } } break;
      case 'me-month': ui('me').month = el.dataset.id; renderPage(); window.scrollTo(0, 0); break;
      case 'tpl-reset':
        if (!confirm('Go back to the built-in estimate template?')) break;
        try { const r = await api('saveSettings', { settings: { estimateTemplate: null } }); S.settings = r.settings; toast('Template reset'); renderPage(); } catch (err) { toast(err.message, true); }
        break;
      case 'bank-recheck':
        el.disabled = true;
        try { await bankRunCheck(); } catch (err) { toast(err.message, true); }
        renderPage();
        break;
      case 'bank-add': {
        const b = S.bank;
        const n = b.lines.filter((l) => l.add && !l.found).length;
        if (!n || !confirm('Add ' + n + ' bank line(s) to the Day Book? They are then sorted into clients, office, salary… by the rules.')) break;
        el.disabled = true; el.textContent = 'Adding…';
        try {
          const r = await api('bankAdd', { lines: b.lines.map((l) => ({ date: l.date, dr: l.dr, cr: l.cr, text: l.text, remark: l.remark || '', add: !!l.add && !l.found })) });
          toast(r.added + ' line(s) added to the Day Book — sorting them now…');
          await runDayBookSync(true);
          b.lines.forEach((l) => { delete l.add; });
          await bankRunCheck();
        } catch (err) { toast(err.message, true); }
        renderPage();
        break;
      }
      case 'att-add-net': {
        const ips = S.ips && S.ips.list;
        if (!ips || !ips.length || !confirm('Save this internet connection (' + ips.join(', ') + ') as the office network?\n\nDo this only while you are in the office.')) break;
        el.disabled = true;
        try {
          const r = await api('attendanceAddNetwork', { ips: ips });
          S.settings.attendance = r.attendance;
          toast('Office network saved — attendance works on it now');
          if (!S.attendanceToday) { const m = await markAttendance('in'); if (m.action === 'in') toast('Attendance marked · ' + m.record.checkIn); }
          renderPage();
        } catch (err) { toast(err.message, true); el.disabled = false; }
        break;
      }
      case 'att-mark':
        el.disabled = true;
        try {
          const ipsNow = await publicIps();
          if (!ipsNow.list.some(ipAllowed) && el.dataset.kind === 'in') { el.disabled = false; askPlace('in'); break; }
          const r = await markAttendance(el.dataset.kind, !!el.dataset.geo);
          toast(r.action === 'in' ? 'Checked in · ' + r.record.checkIn : r.action === 'out' ? 'Checked out · ' + r.record.checkOut : 'Already checked in');
        } catch (err) { toast(err.message, true); }
        renderPage();
        break;
      case 'att-edit': openAttEdit(el.dataset.email, el.dataset.date); break;
      case 'att-csv': {
        const m = ui('attendance').month;
        const days = Number(monthEnd(m).slice(8));
        const head = ['Member'].concat(Array.from({ length: days }, (_, k) => String(k + 1)), ['Present', 'Late', 'Leave', 'Absent']);
        const lines = [head].concat(S.attGrid || []).map((r) => r.map((x) => '"' + String(x).replace(/"/g, '""') + '"').join(','));
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv' }));
        a.download = 'Attendance_' + m + '.csv';
        a.click();
        break;
      }
      case 'att-net': {
        try {
          const ips = await publicIps(true);
          const ta = $('#att-form [name=ipPrefixes]');
          const add = ips.list.map(netPrefix).filter((x) => !ta.value.split('\n').map((y) => y.trim()).includes(x));
          ta.value = ta.value.trim() + (add.length ? (ta.value.trim() ? '\n' : '') + add.join('\n') : '');
          toast(add.length ? 'Added ' + add.join(', ') + ' — press Save' : 'This network is already in the list');
        } catch (err) { toast(err.message, true); }
        break;
      }
      case 'att-here':
        try { const g = await getGeo(); $('#att-form [name=lat]').value = g.latitude.toFixed(6); $('#att-form [name=lng]').value = g.longitude.toFixed(6); toast('Location filled — press Save'); } catch (err) { toast(err.message, true); }
        break;
      case 'member-add': openMember(); break;
      case 'member-edit': openMember(S.users.find((u) => u.id === el.dataset.id)); break;
      case 'member-reset': openReset(S.users.find((u) => u.id === el.dataset.id)); break;
    }
  });

  function onFilter(e) {
    const el = e.target.closest('[data-filter]');
    if (!el) return;
    const page = route().page === 'clients' && route().id ? 'client' : route().page === 'employees' ? 'employee' : route().page;
    ui(page)[el.dataset.filter] = el.value;
    S.ui.pg = {}; // a new filter starts at page 1
    if (el.type === 'search' && e.type === 'change') return;
    renderPage();
  }
  document.addEventListener('input', (e) => {
    if (e.target.matches('input[type=search][data-filter]')) onFilter(e);
    if (e.target.matches('[data-ep]')) estOnInput(e.target);
    if (e.target.matches('[data-guide-q]')) {
      ui('guide').q = e.target.value;
      const pos = e.target.selectionStart;
      renderPage();
      const n = $('[data-guide-q]');
      if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (err) { /* ignore */ } }
    }
  });
  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.guideStep) {
      const [gid, idx] = t.dataset.guideStep.split('|');
      const cur = guideProgress(gid).filter((x) => x !== Number(idx));
      if (t.checked) cur.push(Number(idx));
      store.set('am_guide_' + gid, JSON.stringify(cur));
      const y = window.scrollY;
      renderPage();
      window.scrollTo(0, y);
      return;
    }
    if (t.matches && t.matches('select[data-list]') && t.value === '__new__') {
      const lab = t.dataset.label || 'item'; const v = (prompt(/\?$/.test(lab) ? 'Add a new option for “' + lab + '”:' : 'New ' + lab.toLowerCase() + ':') || '').trim();
      if (!v) { t.value = ''; return; }
      const key = t.dataset.list;
      const cur = list(key);
      if (!cur.includes(v)) {
        const opt = document.createElement('option');
        opt.textContent = v;
        opt.value = v;
        t.insertBefore(opt, t.querySelector('option[value="__new__"]'));
        try {
          const r = await api('saveSettings', { settings: { lists: { [key]: cur.concat([v]) } } });
          S.settings = r.settings;
          toast('"' + v + '" added to ' + (t.dataset.label || key));
        } catch (err) { toast(err.message, true); }
      }
      t.value = v;
      t.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (t.dataset.dupSel) { ui('dups').sel[t.dataset.dupSel] = t.checked; renderPage(); }
    if (t.dataset.dupKeep) { ui('dups').keep[t.dataset.dupKeep] = t.value; renderPage(); }
  });
  document.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-act-change=est-status]')) return;
    try {
      const r = await api('estimateStatus', { estimateNo: S.est.estimateNo, status: e.target.value });
      S.estimates = r.estimates;
      S.est.status = e.target.value;
      toast('Status: ' + e.target.value);
    } catch (err) { toast(err.message, true); }
  });
  window.addEventListener('beforeunload', (e) => { if (S.est && S.est.editing && S.est.dirty) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('change', (e) => { if (e.target.matches('[data-filter]') && e.target.type !== 'search') onFilter(e); });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'bank-file') { bankLoadFile(e.target.files); return; }
    if (e.target.matches('[data-bank-add]') && S.bank) { const l = S.bank.lines[Number(e.target.dataset.bankAdd)]; l.add = e.target.checked; l.addTouched = true; renderPage(); }
  });
  document.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-pay-month]')) return;
    await movePayMonth(e.target.dataset.payMonth, e.target.value, e.target);
  });
  document.addEventListener('input', (e) => {
    if (e.target.matches('[data-bank-remark]') && S.bank) { const l = S.bank.lines[Number(e.target.dataset.bankRemark)]; l.remark = e.target.value; l.remarkTouched = true; }
  });
  document.addEventListener('change', (e) => {
    if (!e.target.matches('[data-missed-p]')) return;
    const [i, k] = e.target.dataset.missedP.split('|');
    const p = missedPeriods().map((x) => Object.assign({}, x));
    p[i][k] = e.target.value; localStorage.setItem(MISSED_KEY, JSON.stringify(p)); renderPage();
  });
  document.addEventListener('change', (e) => { if (e.target.matches('[data-act-change=sheet-tab]')) { ui('sheet').q = ''; loadSheetTab(e.target.value); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#modal-root').innerHTML) closeModal(); });
  window.addEventListener('hashchange', () => { S.navSeq = (S.navSeq || 0) + 1; closeModal(); S.estError = null; renderPage(); window.scrollTo(0, 0); });

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  function render() {
    if (!S.user) return renderLogin();
    if (S.user.mustChange) return renderForcedPassword();
    renderShell();
    renderPage();
  }

  async function start() {
    $('#root').innerHTML = '<div class="loading"><div class="spinner"></div><div>Loading data…</div></div>';
    try {
      await loadAll();
    } catch (e) {
      if (e.code !== 'AUTH') toast(e.message, true);
      clearSession();
    }
    render();
    if (S.user && !S.user.mustChange) { autoAttendance(); autoDayBookSync(); }
  }

  const savedTheme = store.get('am_theme');
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;

  // ---------------------------------------------------------------------------
  // Demo backend (?demo=1) — mirrors the Apps Script API using localStorage
  // ---------------------------------------------------------------------------
  const Demo = (function () {
    const KEY = 'am_demo_db';
    const SEED_USERS = [
      ['Digvijay Jha', 'CEO', 'digvijay@urbaneliving.in', 'Admin'],
      ['Prem Jha', 'Account Executive', 'accounts@urbaneliving.in', 'Accountant'],
      ['Saban Jha', 'IT Manager', 'it@urbaneliving.in', 'Admin'],
    ];
    const DEFAULTS = {
      company: { name: 'Urbane Living', perKmRate: 3, cycleDay: 10, website: 'urbaneliving.in', gstNo: '09AAJFU0647A1ZC', address: 'G-12, Express Green Plaza, Sector-1, Vaishali, Ghaziabad', serviceArea: 'Gurugram, Noida, Delhi, Ghaziabad', logoUrl: '', bankName: '', bankAccount: '', bankIfsc: '', estimatePrefix: 'RFIUL', estimateValidDays: 14 },
      attendance: { ipPrefixes: ['2406:b400:71:93ee'], startTime: '10:00', autoMark: false, geo: { enabled: false, lat: '', lng: '', radius: 200 } },
      estimateCounter: 226,
      estimateTemplate: null,
      imports: [],
      hiddenTabs: [],
      lists: {
        projectTypes: ['Residential', 'Commercial', 'Office', 'Showroom', 'Restaurant', 'Other'],
        clientStatus: ['Ongoing', 'Completed', 'On Hold', 'Cancelled'],
        workTypes: ['False Ceiling', 'Gypsum Ceiling', 'POP Ceiling', 'PVC Ceiling', 'Grid Ceiling', 'Wall Panelling', 'Partition', 'Painting', 'Electrical', 'Carpentry', 'Flooring', 'Other'],
        costTypes: ['Labour', 'Material', 'Transport', 'Other'],
        units: ['sq.ft', 'r.ft', 'nos', 'kg', 'bag', 'box', 'day', 'lot'],
        officeCategories: ['Office Rent', 'Electricity Bill', 'Water Bottle', 'Tea / Coffee / Milk / Sugar', 'Internet / Phone', 'Stationery', 'Cleaning', 'Repair & Maintenance', 'Other'],
        expenseTypes: ['Bike Travel (per km)', 'Fuel', 'Auto / Cab', 'Bus / Train', 'Food', 'Site Material', 'Mobile Recharge', 'Other'],
        paymentModes: ['Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Card'],
        designations: ['CEO', 'COO', 'Account Executive', 'IT Manager', 'Sales Executive', 'Site Supervisor', 'Designer', 'Office Assistant', 'Helper'],
      },
    };
    const TABLE_NAMES = ['Clients', 'ClientWork', 'ClientPayments', 'OfficeExpenses', 'Employees', 'EmployeeExpenses', 'SalaryAdvances', 'SalaryPayments', 'ExpensePayments', 'MoneyIn', 'MoneyOut'];
    const PREFIX = { Clients: 'CL', ClientWork: 'CW', ClientPayments: 'CP', OfficeExpenses: 'OE', Employees: 'EM', EmployeeExpenses: 'EX', SalaryAdvances: 'AD', SalaryPayments: 'SP' };
    let db = null;

    const uid = (p) => p + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const save = () => store.set(KEY, JSON.stringify(db));

    function seed() {
      const now = new Date().toISOString();
      const m0 = thisMonth();
      const m1 = addMonths(m0, -1);
      const m2 = addMonths(m0, -2);
      const d = (m, day) => m + '-' + pad(day);
      const meta = { createdBy: 'accounts@urbaneliving.in', createdAt: now };
      const t = {};
      TABLE_NAMES.forEach((n) => { t[n] = []; });
      const add = (n, r) => { const rec = Object.assign({ id: uid(PREFIX[n]) }, meta, r); t[n].push(rec); return rec; };
      const c1 = add('Clients', { clientCode: 'UL-C-0001', name: 'Rajesh Sharma (Demo)', phone: '98xxxxxx01', city: 'Noida Sec 62', siteAddress: 'Flat 1204, Tower B', projectType: 'Residential', workScope: 'Gypsum false ceiling + painting', estimateRef: 'EST-101', approvedAmount: 285000, startDate: d(m2, 5), status: 'Ongoing' });
      const c2 = add('Clients', { clientCode: 'UL-C-0002', name: 'Café Brew House (Demo)', phone: '98xxxxxx02', city: 'Gurugram', projectType: 'Restaurant', workScope: 'Grid ceiling + wall panelling', estimateRef: 'EST-104', approvedAmount: 420000, startDate: d(m1, 2), status: 'Ongoing' });
      const c3 = add('Clients', { clientCode: 'UL-C-0003', name: 'Neha Verma (Demo)', city: 'Ghaziabad', projectType: 'Residential', workScope: 'POP ceiling', estimateRef: 'EST-097', approvedAmount: 95000, startDate: d(m2, 1), endDate: d(m1, 20), status: 'Completed' });
      [[c1, m2, 8, 'Material', 'Gypsum board 12mm + channels', 'Saint-Gobain dealer', 300, 'sq.ft', 95], [c1, m2, 15, 'Labour', 'Ceiling framing labour', 'Ramesh contractor', 300, 'sq.ft', 22], [c1, m1, 6, 'Material', 'Paint & putty', 'Asian Paints store', 1, 'lot', 18500], [c1, m0, 3, 'Labour', 'Painting labour', 'Sonu painter', 6, 'day', 900],
        [c2, m1, 5, 'Material', 'Grid ceiling tiles 2x2', 'Armstrong distributor', 900, 'sq.ft', 85], [c2, m1, 12, 'Labour', 'Grid installation', 'Ramesh contractor', 900, 'sq.ft', 18], [c2, m0, 4, 'Material', 'WPC wall panels', 'Panel Hub', 40, 'nos', 1450],
        [c3, m2, 4, 'Material', 'POP & accessories', 'Local supplier', 1, 'lot', 21000], [c3, m2, 18, 'Labour', 'POP ceiling labour', 'Ajay team', 450, 'sq.ft', 30]]
        .forEach((w) => add('ClientWork', { clientId: w[0].id, date: d(w[1], w[2]), costType: w[3], workType: w[0] === c2 ? 'Grid Ceiling' : 'False Ceiling', description: w[4], vendor: w[5], qty: w[6], unit: w[7], rate: w[8], amount: w[6] * w[8], vendorPaid: w[2] > 10 && w[1] === m0 ? 'Unpaid' : 'Paid' }));
      [[c1, m2, 6, 100000, 'UPI'], [c1, m1, 10, 80000, 'Bank Transfer'], [c2, m1, 3, 150000, 'Cheque'], [c2, m0, 2, 100000, 'Bank Transfer'], [c3, m2, 2, 50000, 'Cash'], [c3, m1, 21, 45000, 'UPI']]
        .forEach((p) => add('ClientPayments', { clientId: p[0].id, date: d(p[1], p[2]), amount: p[3], mode: p[4], reference: p[4] === 'Cash' ? '' : 'Ref ' + Math.floor(Math.random() * 1e6) }));
      [m2, m1, m0].forEach((m) => {
        add('OfficeExpenses', { date: d(m, 1), category: 'Office Rent', description: 'Monthly rent', amount: 25000, mode: 'Bank Transfer', paidTo: 'Landlord' });
        add('OfficeExpenses', { date: d(m, 7), category: 'Electricity Bill', amount: 3200 + Math.floor(Math.random() * 800), mode: 'UPI', paidTo: 'Electricity board' });
        add('OfficeExpenses', { date: d(m, 9), category: 'Water Bottle', description: '20 bottles', amount: 600, mode: 'Cash' });
        add('OfficeExpenses', { date: d(m, 3), category: 'Tea / Coffee / Milk / Sugar', description: 'Monthly pantry', amount: 1450, mode: 'Cash' });
      });
      const e1 = add('Employees', { empCode: 'UL-E-0001', name: 'Amit Kumar (Demo)', designation: 'Sales Executive', phone: '97xxxxxx11', joiningDate: d(m2, 1), monthlySalary: 22000, status: 'Active' });
      const e2 = add('Employees', { empCode: 'UL-E-0002', name: 'Vikas Yadav (Demo)', designation: 'Site Supervisor', phone: '97xxxxxx12', joiningDate: d(m2, 1), monthlySalary: 26000, status: 'Active' });
      const e3 = add('Employees', { empCode: 'UL-E-0003', name: 'Pooja Singh (Demo)', designation: 'Office Assistant', joiningDate: d(m2, 1), monthlySalary: 15000, status: 'Active' });
      [[e1, m1, 4, 'Office → Noida Sec 62 site → Office', 34, c1], [e1, m1, 12, 'Office → Gurugram café → Office', 58, c2], [e1, m0, 2, 'Office → Gurugram café', 31, c2], [e2, m0, 5, 'Home → Noida site', 18, c1]]
        .forEach((x) => add('EmployeeExpenses', { employeeId: x[0].id, date: d(x[1], x[2]), expenseType: 'Bike Travel (per km)', fromTo: x[3], km: x[4], rate: 3, amount: x[4] * 3, clientId: x[5].id, salaryMonth: x[1] }));
      add('EmployeeExpenses', { employeeId: e2.id, date: d(m0, 6), expenseType: 'Site Material', clientId: c1.id, amount: 450, notes: 'Screws & tape', salaryMonth: m0 });
      add('SalaryAdvances', { employeeId: e2.id, date: d(m0, 3), amount: 5000, mode: 'Cash', salaryMonth: m0, notes: 'Family function' });
      add('SalaryAdvances', { employeeId: e1.id, date: d(m1, 15), amount: 3000, mode: 'UPI', salaryMonth: m1 });
      [e1, e2, e3].forEach((e) => {
        const exp = t.EmployeeExpenses.filter((x) => x.employeeId === e.id && x.salaryMonth === m1).reduce((a, x) => a + x.amount, 0);
        const adv = t.SalaryAdvances.filter((x) => x.employeeId === e.id && x.salaryMonth === m1).reduce((a, x) => a + x.amount, 0);
        const net = e.monthlySalary + exp - adv;
        add('SalaryPayments', { employeeId: e.id, salaryMonth: m1, baseSalary: e.monthlySalary, expenses: exp, advances: adv, deduction: 0, bonus: 0, netPayable: net, paidAmount: net, paidDate: d(m0, 1), mode: 'Bank Transfer' });
      });
      return {
        users: SEED_USERS.map((u, i) => ({ id: 'US-' + (i + 1), name: u[0], designation: u[1], email: u[2], role: u[3], status: 'Active', password: 'demo1234', mustChange: false })),
        settings: JSON.parse(JSON.stringify(DEFAULTS)),
        tables: t,
        sessions: {},
        audit: [],
      };
    }

    function ensure() {
      if (db) return;
      try { db = JSON.parse(store.get(KEY) || 'null'); } catch (e) { db = null; }
      if (!db) { db = seed(); save(); }
    }
    const pub = (u) => ({ id: u.id, name: u.name, designation: u.designation, email: u.email, phone: u.phone, role: u.role, status: u.status, mustChange: !!u.mustChange, lastLogin: u.lastLogin, employeeId: u.employeeId || '', photo: u.photo || '' });
    const fail = (msg, code) => ({ ok: false, error: msg, code: code || '' });

    function call(req) {
      ensure();
      if (req.action === 'login') {
        const u = db.users.find((x) => x.email === String(req.email || '').trim().toLowerCase());
        if (!u || u.status !== 'Active' || u.password !== req.password) return fail('Invalid email or password');
        const token = uid('T');
        db.sessions[token] = u.id;
        u.lastLogin = new Date().toISOString();
        save();
        return { ok: true, token: token, user: pub(u) };
      }
      const user = db.users.find((x) => x.id === db.sessions[req.token]);
      if (!user) return fail('Please log in', 'AUTH');
      const write = WRITE_ROLES.includes(user.role);
      const log = (action, table, id) => { db.audit.unshift({ timestamp: new Date().toISOString(), user: user.email, action: action, table: table, recordId: id, details: '' }); };
      switch (req.action) {
        case 'logout': delete db.sessions[req.token]; save(); return { ok: true };
        case 'bootstrap': {
          db.settings = Object.assign(JSON.parse(JSON.stringify(DEFAULTS)), db.settings);
          db.estimates = db.estimates || [];
          db.attendance = db.attendance || [];
          const est = db.estimates.map((r) => { const o = Object.assign({}, r); delete o.data; delete o.logs; return o; });
          const emp = db.tables.Employees.find((e) => e.id === user.employeeId) || db.tables.Employees.find((e) => (e.email && e.email === user.email) || e.name.toLowerCase() === user.name.toLowerCase());
          const mine = (t) => (emp ? db.tables[t].filter((r) => r.employeeId === emp.id) : []);
          const me = emp ? { employee: emp, expenses: mine('EmployeeExpenses'), advances: mine('SalaryAdvances'), payments: mine('SalaryPayments') } : { employee: null };
          (db.leaves || []).forEach((l) => { l.canDecide = l.status === 'Pending' && l.email !== user.email && user.role === 'Admin'; });
          return { ok: true, guides: db.guides || [], leaves: db.leaves || [], me: me, user: pub(user), settings: db.settings, data: JSON.parse(JSON.stringify(db.tables)), users: db.users.map(pub), estimates: est, attendanceToday: db.attendance.find((r) => r.email === user.email && r.date === today()) || null };
        }
        case 'estimatesList': return { ok: true, estimates: (db.estimates || []).map((r) => { const x = Object.assign({}, r); delete x.data; delete x.logs; return x; }) };
        case 'removeMany': db.tables[req.table] = db.tables[req.table].filter((x) => !req.ids.includes(x.id)); save(); return { ok: true, removed: req.ids.length };
        case 'mergeRecords': {
          const col = req.table === 'Clients' ? 'clientId' : 'employeeId';
          Object.keys(db.tables).forEach((t) => db.tables[t].forEach((r) => { if (req.removeIds.includes(r[col])) r[col] = req.keepId; }));
          db.tables[req.table] = db.tables[req.table].filter((x) => !req.removeIds.includes(x.id)); save();
          return { ok: true, removed: req.removeIds.length, moved: 0 };
        }
        case 'guidesList': return { ok: true, guides: db.guides || [] };
        case 'guideSave': {
          db.guides = db.guides || [];
          const g = req.guide;
          if (g.id) Object.assign(db.guides.find((x) => x.id === g.id), { data: g.data });
          else db.guides.push({ id: uid('GD'), sort: db.guides.length + 1, data: g.data });
          save(); return { ok: true, guides: db.guides };
        }
        case 'guideDelete': db.guides = (db.guides || []).filter((x) => x.id !== req.id); save(); return { ok: true, guides: db.guides };
        case 'leaveSubmit': {
          db.leaves = db.leaves || [];
          db.leaves.push(Object.assign({ id: uid('LV'), email: user.email, name: user.name, designation: user.designation || '', status: 'Pending', days: 1, createdAt: new Date().toISOString() }, req.record));
          save(); return { ok: true, leaves: db.leaves };
        }
        case 'leaveCancel': db.leaves.find((x) => x.id === req.id).status = 'Cancelled'; save(); return { ok: true, leaves: db.leaves };
        case 'leaveDecide': Object.assign(db.leaves.find((x) => x.id === req.id), { status: req.decision, decidedBy: user.email, decisionNote: req.note }); save(); return { ok: true, leaves: db.leaves };
        case 'setPhoto': user.photo = req.photo; save(); return { ok: true, photo: req.photo };
        case 'estimateGet': { const r = (db.estimates || []).find((x) => x.id === req.id); return r ? { ok: true, record: JSON.parse(JSON.stringify(r)) } : fail('Estimate not found'); }
        case 'estimateSave': {
          db.estimates = db.estimates || [];
          const rec = req.record;
          const now = new Date().toISOString();
          const tot = rec.data.sections.reduce((a, x) => a + x.items.reduce((b, i) => b + (parseFloat(i.amount) || 0), 0), 0);
          let no = rec.estimateNo;
          let version = 1;
          if (req.mode === 'new') { db.settings.estimateCounter = (db.settings.estimateCounter || 226) + 1; no = 'RFIUL' + today().slice(5, 7) + today().slice(8) + db.settings.estimateCounter; }
          else version = Math.max.apply(null, db.estimates.filter((x) => x.estimateNo === no).map((x) => x.version)) + 1;
          const first = db.estimates.find((x) => x.estimateNo === no && x.version === 1);
          const o = { id: uid('ES'), estimateNo: no, version: version, isOriginal: version === 1, estimateDate: rec.estimateDate, clientName: rec.client.name, clientPhone: rec.client.phone || '', clientAddress: rec.client.address || '', grandTotal: tot, status: 'Draft', clientId: '', data: rec.data, logs: [{ time: now, user: user.email, action: version === 1 ? 'Saved original ' + no : 'Updated to V' + version }].concat((rec.newLogs || []).map((a) => ({ time: now, user: user.email, action: a }))), createdBy: first ? first.createdBy : user.email, updatedBy: user.email, updatedAt: now };
          db.estimates.push(o); save();
          return { ok: true, record: JSON.parse(JSON.stringify(o)), estimates: db.estimates.map((r) => { const x = Object.assign({}, r); delete x.data; delete x.logs; return x; }) };
        }
        case 'estimateDelete': db.estimates = db.estimates.filter((x) => x.id !== req.id); save(); return { ok: true, estimates: db.estimates.map((r) => { const x = Object.assign({}, r); delete x.data; delete x.logs; return x; }) };
        case 'estimateStatus': db.estimates.filter((x) => x.estimateNo === req.estimateNo).forEach((x) => { x.status = req.status; }); save(); return { ok: true, estimates: db.estimates.map((r) => { const x = Object.assign({}, r); delete x.data; delete x.logs; return x; }) };
        case 'attendanceMark': {
          db.attendance = db.attendance || [];
          const t = new Date().toTimeString().slice(0, 5);
          let r = db.attendance.find((x) => x.email === user.email && x.date === today());
          if (!r) { r = { id: uid('AT'), date: today(), email: user.email, name: user.name, checkIn: t, checkOut: '', ip: req.ip, method: 'Demo', status: t > '10:00' ? 'Late' : 'Present', notes: '' }; db.attendance.push(r); save(); return { ok: true, record: r, action: 'in' }; }
          if (req.kind === 'in') return { ok: true, record: r, action: 'already' };
          r.checkOut = t; save(); return { ok: true, record: r, action: 'out' };
        }
        case 'attendanceList': return { ok: true, rows: (db.attendance || []).filter((x) => x.date >= req.from && x.date <= req.to && (user.role === 'Admin' || x.email === user.email)) };
        case 'attendanceSave': {
          const t = db.users.find((u) => u.email === req.record.email);
          let r = db.attendance.find((x) => x.email === t.email && x.date === req.record.date);
          if (!r) { r = { id: uid('AT'), date: req.record.date, email: t.email, name: t.name, ip: '', method: 'Manual (Admin)' }; db.attendance.push(r); }
          Object.assign(r, { status: req.record.status, checkIn: req.record.checkIn, checkOut: req.record.checkOut, notes: req.record.notes }); save();
          return { ok: true };
        }
        case 'changePassword':
          if (req.oldPassword !== user.password) return fail('Current password is wrong');
          user.password = req.newPassword; user.mustChange = false; save(); return { ok: true };
        case 'save': {
          if (!write) return fail('You do not have permission for this action');
          const arr = db.tables[req.table];
          if (!arr) return fail('Invalid table');
          const r = Object.assign({}, req.record);
          const now = new Date().toISOString();
          if (req.table === 'SalaryPayments' && arr.some((x) => x.id !== r.id && x.employeeId === r.employeeId && x.salaryMonth === r.salaryMonth)) return fail('A record for this salaryMonth + employeeId already exists — edit that one instead');
          if (r.id) {
            const i = arr.findIndex((x) => x.id === r.id);
            if (i < 0) return fail('Record not found');
            arr[i] = Object.assign({}, arr[i], r, { updatedBy: user.email, updatedAt: now });
            log('update', req.table, r.id); save();
            return { ok: true, record: arr[i] };
          }
          r.id = uid(PREFIX[req.table]);
          Object.assign(r, { createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now });
          if (req.table === 'Clients' && !r.clientCode) r.clientCode = 'UL-C-' + String(arr.length + 1).padStart(4, '0');
          if (req.table === 'Employees' && !r.empCode) r.empCode = 'UL-E-' + String(arr.length + 1).padStart(4, '0');
          arr.push(r); log('create', req.table, r.id); save();
          return { ok: true, record: r };
        }
        case 'remove': {
          if (!write) return fail('You do not have permission for this action');
          const kids = { Clients: [['ClientWork', 'clientId'], ['ClientPayments', 'clientId'], ['EmployeeExpenses', 'clientId']], Employees: [['EmployeeExpenses', 'employeeId'], ['SalaryAdvances', 'employeeId'], ['SalaryPayments', 'employeeId']] }[req.table] || [];
          for (const k of kids) {
            const n = db.tables[k[0]].filter((x) => x[k[1]] === req.id).length;
            if (n) return fail('Cannot delete: ' + n + ' linked ' + k[0] + ' record(s) exist. Delete them first or mark this record inactive.');
          }
          db.tables[req.table] = db.tables[req.table].filter((x) => x.id !== req.id);
          log('delete', req.table, req.id); save();
          return { ok: true };
        }
        case 'saveUser': {
          if (user.role !== 'Admin') return fail('You do not have permission for this action');
          const r = req.record;
          const email = String(r.email || '').trim().toLowerCase();
          if (!r.name || !email) return fail('Name and email are required');
          if (db.users.some((x) => x.email === email && x.id !== r.id)) return fail('A member with this email already exists');
          if (r.id) Object.assign(db.users.find((x) => x.id === r.id), r, { email: email });
          else {
            if (!req.password || req.password.length < 8) return fail('Password must be at least 8 characters');
            db.users.push(Object.assign({}, r, { id: uid('US'), email: email, password: req.password, mustChange: true }));
          }
          log(r.id ? 'update' : 'create', 'Users', r.id || ''); save();
          return { ok: true };
        }
        case 'resetPassword': {
          if (user.role !== 'Admin') return fail('You do not have permission for this action');
          const u = db.users.find((x) => x.id === req.id);
          u.password = req.password; u.mustChange = true; save();
          return { ok: true };
        }
        case 'saveSettings':
          if (!write) return fail('You do not have permission for this action');
          if (req.settings.company) db.settings.company = Object.assign(db.settings.company, req.settings.company);
          ['attendance', 'estimateCounter', 'estimateTemplate', 'accountOpening'].forEach((k) => { if (k in req.settings) db.settings[k] = req.settings[k]; });
          Object.assign(db.settings.lists, req.settings.lists || {});
          if ('employeeSource' in req.settings) db.settings.employeeSource = req.settings.employeeSource;
          log('update', 'Settings', ''); save();
          return { ok: true, settings: db.settings };
        case 'audit': return { ok: true, rows: db.audit.slice(0, req.limit || 300) };
        case 'sheetTabs': {
          if (!db.raw) db.raw = { 'Staff List (Demo)': [['URBANE LIVING — STAFF', '', '', '', ''], ['NAME', 'DESIGNATION', 'EMAIL ADDRESS', 'MOBILE NUMBER', 'SALARY'], ['Archit Kumar', 'Sales Executive', 'sales1@example.com', '9000000001', '18000'], ['Karun Kumar', 'Sales Executive', 'sales2@example.com', '9000000002', '18000'], ['Divya Singh', 'Design Manager', 'design1@example.com', '9000000003', '30000']], 'Old Records (Demo)': [['Date', 'Client', 'Particulars', 'Amount'], ['05-09-2026', 'Rajesh Sharma', 'Advance received', '₹50,000'], ['12-09-2026', 'Café Brew House', 'Material purchase', '₹18,400']] };
          const tabs = Object.keys(db.raw);
          const name = tabs.includes(req.name) ? req.name : tabs[0];
          const w = db.raw[name].reduce((m, r) => Math.max(m, r.length), 0);
          return { ok: true, tabs: tabs, name: name, rows: db.raw[name].map((r) => { const x = r.map(String); while (x.length < w) x.push(''); return x; }) };
        }
        case 'sheetRowSave': case 'sheetRowDelete': case 'sheetAddColumn': {
          if (!write) return fail('You do not have permission for this action');
          const t = db.raw[req.name];
          if (req.action === 'sheetAddColumn') { const hr = t[req.headerRow - 1]; const w = t.reduce((m, r) => Math.max(m, r.length), 0); while (hr.length < w) hr.push(''); hr.push(req.label); save(); return { ok: true }; }
          if (req.action === 'sheetRowDelete') t.splice(req.row - 1, 1);
          else if (req.row) t[req.row - 1] = req.values; else t.push(req.values);
          save(); return { ok: true };
        }
        case 'setHiddenTabs': db.settings.hiddenTabs = req.tabs; save(); return { ok: true, settings: db.settings };
        case 'importBatch': case 'undoImport': return fail('Import is not available in demo mode');
        case 'importEmployees': {
          if (!write) return fail('You do not have permission for this action');
          let created = 0; let updated = 0;
          (req.records || []).forEach((r) => {
            const e = db.tables.Employees.find((x) => (r.email && x.email === r.email) || x.name.toLowerCase() === r.name.toLowerCase());
            if (e) { let ch = false; Object.keys(r).forEach((k) => { if (r[k] !== '' && String(r[k]) !== String(e[k])) { e[k] = r[k]; ch = true; } }); if (ch) updated++; }
            else { const o = Object.assign({ status: 'Active', monthlySalary: 0 }, r); Object.keys(o).forEach((k) => { if (o[k] === '') delete o[k]; }); o.id = uid('EM'); o.empCode = 'UL-E-' + String(db.tables.Employees.length + 1).padStart(4, '0'); o.createdBy = user.email; o.createdAt = new Date().toISOString(); db.tables.Employees.push(o); created++; }
          });
          if (db.settings.employeeSource && db.settings.employeeSource.tab === req.source) Object.assign(db.settings.employeeSource, { lastSync: new Date().toISOString(), lastSyncBy: user.email });
          save();
          return { ok: true, created: created, updated: updated, records: JSON.parse(JSON.stringify(db.tables.Employees)), settings: db.settings };
        }
        default: return fail('Unknown action');
      }
    }
    return { call: call };
  })();

  if (S.token) start(); else render();
})();
