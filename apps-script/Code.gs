/**
 * Account Master — Google Apps Script backend
 * Urbane Living
 *
 * The Google Sheet is the database. Each table below is one tab; row 1 holds
 * the column headers. Deploy this script as a Web App (see README.md) and put
 * the Web App URL in assets/js/config.js.
 */

const API_VERSION = '2026-12-17.1';
const DOCS_FOLDER = 'Urbane Living - Client Documents';
const MAX_DOC_BYTES = 10 * 1024 * 1024;
const SPREADSHEET_ID = '1MAtOq_XKFCRWr7cMFMWYiEVXl71C9tokYj2NCeA2pkQ';
const SESSION_DAYS = 7;
const MAX_LOGIN_FAILS = 5;
const ROLES = ['Admin', 'Accountant', 'Viewer', 'Staff'];
const WRITE_ROLES = ['Admin', 'Accountant'];
// Roles that see the accounts (clients' money, office, salary). Staff only see their own work.
const ACCOUNTS_ROLES = ['Admin', 'Accountant', 'Viewer'];
const TZ = 'Asia/Kolkata';

// First members created by setup(). Each gets a one-time password printed in
// the execution log and must change it on first login.
const SEED_USERS = [
  { name: 'Digvijay Jha', designation: 'CEO', email: 'digvijay@urbaneliving.in', role: 'Admin' },
  { name: 'Prem Jha', designation: 'Account Executive', email: 'accounts@urbaneliving.in', role: 'Accountant' },
  { name: 'Saban Jha', designation: 'IT Manager', email: 'it@urbaneliving.in', role: 'Admin' },
];

// ---------------------------------------------------------------------------
// Schema. Field spec: "name:type", type is text | number | date | month.
// Keep in sync with TABLES in assets/js/app.js.
// ---------------------------------------------------------------------------
const META_FIELDS = 'createdBy createdAt updatedBy updatedAt';

const SCHEMA = {
  Users: {
    fields: 'id name designation email phone role status passwordHash salt mustChange lastLogin employeeId photo ' + META_FIELDS,
  },
  Clients: {
    editable: true, prefix: 'CL',
    fields: 'id clientCode name phone email siteAddress city projectType workScope estimateRef approvedAmount:number startDate:date endDate:date status notes ' + META_FIELDS,
    required: ['name'],
  },
  ClientWork: {
    editable: true, prefix: 'CW',
    fields: 'id date:date clientId workType costType description vendor qty:number unit rate:number amount:number billNo vendorPaid notes billFile account ' + META_FIELDS,
    required: ['date', 'clientId', 'costType', 'amount'],
    refs: { clientId: 'Clients' },
  },
  ClientPayments: {
    editable: true, prefix: 'CP',
    fields: 'id date:date clientId amount:number mode reference notes account ' + META_FIELDS,
    required: ['date', 'clientId', 'amount'],
    refs: { clientId: 'Clients' },
  },
  OfficeExpenses: {
    editable: true, prefix: 'OE',
    fields: 'id date:date category description amount:number mode paidTo billNo notes billFile account ' + META_FIELDS,
    required: ['date', 'category', 'amount'],
  },
  Employees: {
    editable: true, prefix: 'EM',
    fields: 'id empCode name designation phone email joiningDate:date monthlySalary:number perKmRate:number bankDetails status notes settledTill:month salaryHistory leavingDate:date ' + META_FIELDS,
    required: ['name', 'monthlySalary'],
  },
  EmployeeExpenses: {
    editable: true, prefix: 'EX',
    fields: 'id date:date employeeId expenseType clientId fromTo km:number rate:number amount:number salaryMonth:month officeCategory notes billFile monthSet ' + META_FIELDS,
    required: ['date', 'employeeId', 'expenseType', 'amount', 'salaryMonth'],
    refs: { employeeId: 'Employees', clientId: 'Clients' },
  },
  SalaryAdvances: {
    editable: true, prefix: 'AD',
    fields: 'id date:date employeeId amount:number mode salaryMonth:month notes monthSet account ' + META_FIELDS,
    required: ['date', 'employeeId', 'amount', 'salaryMonth'],
    refs: { employeeId: 'Employees' },
  },
  SalaryPayments: {
    editable: true, prefix: 'SP',
    fields: 'id salaryMonth:month employeeId baseSalary:number expenses:number advances:number deduction:number bonus:number netPayable:number paidAmount:number paidDate:date mode notes account ' + META_FIELDS,
    required: ['salaryMonth', 'employeeId', 'paidAmount', 'paidDate'],
    refs: { employeeId: 'Employees' },
    unique: ['salaryMonth', 'employeeId'],
  },
  // Conveyance / expense money paid to an employee: it pays off their expenses (not their salary).
  ExpensePayments: {
    editable: true, prefix: 'EP',
    fields: 'id date:date employeeId amount:number mode salaryMonth:month notes monthSet account ' + META_FIELDS,
    required: ['date', 'employeeId', 'amount', 'salaryMonth'],
    refs: { employeeId: 'Employees' },
  },
  // Money that comes in from anyone but a client: the owner's capital, a loan, a refund,
  // an advance an employee gives back, other income.
  MoneyIn: {
    editable: true, prefix: 'MI',
    fields: 'id date:date fromType employeeId fromName type amount:number mode reference notes account ' + META_FIELDS,
    required: ['date', 'fromType', 'type', 'amount'],
    refs: { employeeId: 'Employees' },
  },
  // Money out that is not a cost: taken by / repaid to a director, a loan repaid, a transfer to own account / cash
  MoneyOut: { editable: true, prefix: 'MO', fields: 'id date:date type employeeId toName amount:number mode account toAccount reference notes ' + META_FIELDS, required: ['date', 'type', 'amount'], refs: { employeeId: 'Employees' } },
  Estimates: {
    fields: 'id estimateNo version:number isOriginal estimateDate:date clientName clientPhone clientAddress grandTotal:number status clientId data logs ' + META_FIELDS,
  },
  Attendance: {
    fields: 'id date:date email name checkIn checkOut ip method status notes ' + META_FIELDS,
  },
  Documents: {
    fields: 'id clientId estimateNo recordTable recordId kind name mime size:number fileId notes status decidedBy decidedAt decisionNote ' + META_FIELDS,
  },
  Guides: { fields: 'id sort:number category title data ' + META_FIELDS },
  LeaveRequests: {
    fields: 'id email name designation type fromDate:date toDate:date days:number reason status decidedBy decidedAt decisionNote ' + META_FIELDS,
  },
  DayBookLinks: { fields: 'id hash kind recordTable recordId amount:number date:date summary note ' + META_FIELDS },
  Settings: { fields: 'key value updatedBy updatedAt' },
  AuditLog: { fields: 'timestamp user action table recordId details' },
};

// Records that block deletion of a parent row.
const CHILDREN = {
  Clients: [['ClientWork', 'clientId'], ['ClientPayments', 'clientId'], ['EmployeeExpenses', 'clientId']],
  Employees: [['EmployeeExpenses', 'employeeId'], ['SalaryAdvances', 'employeeId'], ['SalaryPayments', 'employeeId'], ['ExpensePayments', 'employeeId'], ['MoneyIn', 'employeeId'], ['MoneyOut', 'employeeId']],
};

const DEFAULT_SETTINGS = {
  company: {
    name: 'Urbane Living', perKmRate: 3, cycleDay: 10, website: 'urbaneliving.in', gstNo: '09AAJFU0647A1ZC',
    address: 'G-12, Express Green Plaza, Sector-1, Vaishali, Ghaziabad', serviceArea: 'Gurugram, Noida, Delhi, Ghaziabad',
    logoUrl: '',
    bankName: 'Federal Bank', bankAccount: '21500200007494', bankIfsc: 'FDRL0002150', estimatePrefix: 'RFIUL', estimateValidDays: 14,
  },
  attendance: { ipPrefixes: ['2406:b400:71:93ee'], startTime: '10:00', autoMark: true, geo: { enabled: false, lat: '', lng: '', radius: 200 } },
  estimateCounter: 226,
  estimateTemplate: null,
  employeeSource: null,
  imports: [],
  hiddenTabs: [],
  mirror: { enabled: true, spreadsheetId: '', tab: 'Day Book', readEnabled: true, expenseTabs: true, lastSync: '', lastResult: '' },
  dayBookRules: null,
  leaveApprovers: [
    // every Admin also approves all requests (see canApproveLeave_)
    { email: 'digvijay@urbaneliving.in', scope: 'all' },
    { email: 'it@urbaneliving.in', scope: 'all' }, { email: 'vibhooti@urbaneliving.in', scope: 'sales' },
  ],
  notifications: {
    email: true,
    managers: [], // empty = every active Admin
    events: { late: true, leaveRequest: true, leaveDecision: true, salaryPaid: true, advance: true, expense: true, clientPayment: true, estimateApproved: true, approval: true },
  },
  lists: {
    projectTypes: ['Residential', 'Commercial', 'Office', 'Showroom', 'Restaurant', 'Other'],
    clientStatus: ['Ongoing', 'Completed', 'On Hold', 'Cancelled'],
    workTypes: ['False Ceiling', 'Gypsum Ceiling', 'POP Ceiling', 'PVC Ceiling', 'Grid Ceiling', 'Wall Panelling', 'Partition', 'Painting', 'Electrical', 'Carpentry', 'Flooring', 'Other'],
    costTypes: ['Labour', 'Material', 'Transport', 'Other'],
    units: ['sq.ft', 'r.ft', 'nos', 'kg', 'bag', 'box', 'day', 'lot'],
    officeCategories: ['Office Rent', 'Electricity Bill', 'Water Bottle', 'Tea / Coffee / Milk / Sugar', 'Internet / Phone', 'Stationery', 'Cleaning', 'Repair & Maintenance', 'Other'],
    expenseTypes: ['Bike Travel (per km)', 'Fuel', 'Auto / Cab', 'Bus / Train', 'Food', 'Site Material', 'Mobile Recharge', 'Other'],
    paymentModes: ['Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Card'],
    // whose money: the company's bank, or a director's own bank / card (the company then owes them)
    payAccounts: ['Company bank', 'Abhishek Mishra — own bank', 'Abhishek Mishra — credit card', 'Company cash'],
    // "What is it?" on Money received / Money paid out — the first five of each are built in; more can be added
    moneyInTypes: ['Capital (owner’s money)', 'Loan', 'Advance returned', 'Refund', 'Other income'],
    moneyOutTypes: ['Taken by director (drawings)', 'Repaid to director', 'Transfer to own account / cash', 'Loan repaid', 'Other'],
    designations: ['CEO', 'COO', 'Account Executive', 'IT Manager', 'Sales Executive', 'Site Supervisor', 'Designer', 'Office Assistant', 'Helper'],
  },
};

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------
function doGet() {
  return json_({ ok: true, app: 'Account Master API', version: API_VERSION, time: new Date().toISOString() });
}

function doPost(e) {
  resetMemo_();
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  try {
    return json_(Object.assign({ ok: true }, route_(req)));
  } catch (err) {
    const msg = err.message || String(err);
    if (/lock timeout|another process was holding the lock/i.test(msg)) return json_({ ok: false, error: 'The dashboard is busy (the Day Book sync is running). Please try again in a minute.', code: 'BUSY' });
    return json_({ ok: false, error: msg, code: err.code || '' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  if (req.action === 'login') return login_(req.email, req.password);
  const user = auth_(req.token);
  const open = ['logout', 'bootstrap', 'changePassword'];
  if (isTrue_(user.mustChange) && open.indexOf(req.action) < 0) {
    throw err_('Please change your password first', 'MUST_CHANGE');
  }
  switch (req.action) {
    case 'logout': endSession_(req.token); return {};
    case 'bootstrap': return bootstrap_(user);
    case 'changePassword': return changePassword_(user, req.oldPassword, req.newPassword);
    case 'save': return saveRecord_(user, req.table, req.record, req.newId);
    case 'remove': return removeRecord_(user, req.table, req.id);
    case 'saveUser': return saveUser_(user, req.record, req.password, req.sendEmail);
    case 'resetPassword': return resetPassword_(user, req.id, req.password, req.sendEmail);
    case 'saveSettings': return saveSettings_(user, req.settings);
    case 'audit': return { rows: auditRows_(user, req.limit) };
    case 'sheetTabs': needRole_(user, ACCOUNTS_ROLES); return sheetTabs_(req.name, user.role === 'Admin');
    case 'sheetRowSave': return sheetRowSave_(user, req.name, req.row, req.values, req.original);
    case 'sheetRowDelete': return sheetRowDelete_(user, req.name, req.row, req.original);
    case 'sheetAddColumn': return sheetAddColumn_(user, req.name, req.headerRow, req.label);
    case 'importEmployees': return importEmployees_(user, req.records, req.source);
    case 'importBatch': return importBatch_(user, req.data);
    case 'undoImport': return undoImport_(user, req.tag);
    case 'setHiddenTabs': return setHiddenTabs_(user, req.tabs);
    case 'setPhoto': return setPhoto_(user, req.photo);
    case 'mirrorSyncAll': return mirrorSyncAll_(user);
    case 'dayBookSync': needRole_(user, WRITE_ROLES); return { result: syncDayBook_(user) };
    case 'dayBookPreview': needRole_(user, WRITE_ROLES); return { rows: previewDayBook_() };
    case 'bankCheck': needRole_(user, WRITE_ROLES); return { lines: bankCheck_(req.lines) };
    case 'setPayMonth': return setPayMonth_(user, req.ref, req.month);
    case 'ignoreTabLine': return ignoreTabLine_(user, req.id);
    case 'setDoubt': return setDoubt_(user, req.key, req.note);
    case 'startFresh': return startFresh_(user, req.confirm);
    case 'bankAdd': return bankAdd_(user, req.lines);
    case 'guidesList': return { guides: guidesList_() };
    case 'guideSave': return guideSave_(user, req.guide);
    case 'guideDelete': return guideDelete_(user, req.id);
    case 'leaveList': return { leaves: leaveList_(user) };
    case 'leaveSubmit': return leaveSubmit_(user, req.record);
    case 'leaveDecide': return leaveDecide_(user, req.id, req.decision, req.note);
    case 'leaveCancel': return leaveCancel_(user, req.id);
    case 'docList': return { docs: docList_(user, req.clientId, req.estimateNo) };
    case 'docUpload': return docUpload_(user, req);
    case 'docGet': return docGet_(user, req.id);
    case 'docDelete': return docDelete_(user, req.id);
    case 'docDecide': return docDecide_(user, req.id, req.decision, req.note);
    case 'estimateLinkClient': return estimateLinkClient_(user, req.estimateNo, req.clientId);
    case 'estimatesList': return { estimates: estimatesList_(user) };
    case 'removeMany': return removeMany_(user, req.table, req.ids);
    case 'mergeRecords': return mergeRecords_(user, req.table, req.keepId, req.removeIds);
    case 'estimateGet': return { record: estimateGet_(user, req.id) };
    case 'estimateSave': return estimateSave_(user, req.record, req.mode);
    case 'estimateDelete': return estimateDelete_(user, req.id);
    case 'estimateStatus': return estimateStatus_(user, req.estimateNo, req.status);
    case 'estimateToClient': return estimateToClient_(user, req.estimateNo);
    case 'estimateImport': return estimateImport_(user, req.records);
    case 'attendanceMark': return attendanceMark_(user, req);
    case 'attendanceAddNetwork': return attendanceAddNetwork_(user, req.ips);
    case 'attendanceList': return { rows: attendanceList_(user, req.from, req.to) };
    case 'attendanceSave': return attendanceSave_(user, req.record);
    default: throw err_('Unknown action: ' + req.action);
  }
}

function err_(msg, code) {
  const e = new Error(msg);
  e.code = code || '';
  return e;
}

// ---------------------------------------------------------------------------
// Auth & sessions
// ---------------------------------------------------------------------------
function hash_(password, salt) {
  let h = salt + '|' + password;
  for (let i = 0; i < 300; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8));
  }
  return h;
}

function setPassword_(u, password) {
  if (!password || String(password).length < 8) throw err_('Password must be at least 8 characters');
  u.salt = Utilities.getUuid();
  u.passwordHash = hash_(String(password), u.salt);
}

function login_(email, password) {
  email = String(email || '').trim().toLowerCase();
  const cache = CacheService.getScriptCache();
  const key = 'fail_' + email;
  const fails = Number(cache.get(key) || 0);
  if (fails >= MAX_LOGIN_FAILS) throw err_('Too many failed attempts. Try again after 15 minutes.');

  const u = readTable_('Users').filter(function (x) { return x.email.toLowerCase() === email; })[0];
  if (!u || u.status !== 'Active' || !u.passwordHash || hash_(String(password || ''), u.salt) !== u.passwordHash) {
    cache.put(key, String(fails + 1), 900);
    throw err_('Invalid email or password');
  }
  cache.remove(key);

  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const props = PropertiesService.getScriptProperties();
  props.setProperty('S_' + token, JSON.stringify({ uid: u.id, exp: Date.now() + SESSION_DAYS * 864e5 }));
  cleanupSessions_(props);
  patchRow_('Users', u.id, { lastLogin: new Date().toISOString() });
  return { token: token, user: publicUser_(u) };
}

function auth_(token) {
  if (!token) throw err_('Please log in', 'AUTH');
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty('S_' + token);
  if (!raw) throw err_('Session expired, please log in again', 'AUTH');
  const s = JSON.parse(raw);
  if (s.exp < Date.now()) {
    props.deleteProperty('S_' + token);
    throw err_('Session expired, please log in again', 'AUTH');
  }
  const u = readTable_('Users').filter(function (x) { return x.id === s.uid; })[0];
  if (!u || u.status !== 'Active') throw err_('Account disabled', 'AUTH');
  return u;
}

function endSession_(token) {
  PropertiesService.getScriptProperties().deleteProperty('S_' + token);
}

function cleanupSessions_(props) {
  const all = props.getProperties();
  const now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('S_') !== 0) return;
    try {
      if (JSON.parse(all[k]).exp < now) props.deleteProperty(k);
    } catch (e) {
      props.deleteProperty(k);
    }
  });
}

function endUserSessions_(uid) {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('S_') === 0 && all[k].indexOf('"' + uid + '"') >= 0) props.deleteProperty(k);
  });
}

function publicUser_(u) {
  return {
    id: u.id, name: u.name, designation: u.designation, email: u.email, phone: u.phone,
    role: u.role, status: u.status, mustChange: isTrue_(u.mustChange), lastLogin: u.lastLogin, employeeId: u.employeeId || '', photo: u.photo || '',
  };
}

function isTrue_(v) {
  return String(v).toUpperCase() === 'TRUE';
}

function needRole_(user, roles) {
  if (roles.indexOf(user.role) < 0) throw err_('You do not have permission for this action', 'FORBIDDEN');
}

function changePassword_(user, oldPassword, newPassword) {
  if (hash_(String(oldPassword || ''), user.salt) !== user.passwordHash) throw err_('Current password is wrong');
  const u = { salt: '', passwordHash: '' };
  setPassword_(u, newPassword);
  patchRow_('Users', user.id, { salt: u.salt, passwordHash: u.passwordHash, mustChange: 'FALSE', updatedBy: user.email, updatedAt: new Date().toISOString() });
  audit_(user, 'password', 'Users', user.id, 'Changed own password');
  return {};
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
function bootstrap_(user) {
  TABLE_MEMO_ = {}; // read-only request: read each tab once
  try { return bootstrapRun_(user); } finally { TABLE_MEMO_ = null; }
}

function bootstrapRun_(user) {
  const data = {};
  const accounts = ACCOUNTS_ROLES.indexOf(user.role) >= 0;
  Object.keys(SCHEMA).forEach(function (t) {
    if (SCHEMA[t].editable && accounts) data[t] = readTable_(t);
  });
  const users = readTable_('Users');
  const settings = readSettings_();
  if (!accounts) settings.lists = {};
  return {
    apiVersion: API_VERSION,
    user: publicUser_(user),
    settings: settings,
    data: data,
    estimates: estimatesList_(user),
    me: mySelf_(user),
    guides: guidesList_(),
    defaultRules: WRITE_ROLES.indexOf(user.role) >= 0 ? defaultDayBookRules_() : [],
    leaves: leaveList_(user),
    autoSync: WRITE_ROLES.indexOf(user.role) >= 0 ? ensureAutoSync_() : false,
    salarySheet: accounts ? salarySheetMonths_() : {},
    tabAdvances: accounts ? settingJson_('tabAdvances', {}) : {},
    tabSkipped: accounts ? settingJson_('tabSkipped', {}) : {},
    doubts: accounts ? settingJson_('doubts', {}) : {},
    autoDoubts: accounts ? settingJson_('autoDoubts', {}) : {},
    personLedger: (function () { const all = settingJson_('personLedger', {}); if (accounts) return all; const me = linkedEmployee_(user); const id = me && me.id; return id && all[id] ? { [id]: all[id] } : {}; })(),
    salaryLines: accounts ? salaryLines_() : [],
    clientsLite: accounts ? [] : readTable_('Clients').map(function (c) {
      return { id: c.id, name: c.name, clientCode: c.clientCode, phone: c.phone, city: c.city, siteAddress: c.siteAddress, projectType: c.projectType, workScope: c.workScope, status: c.status, estimateRef: c.estimateRef, startDate: c.startDate };
    }),
    approver: isApprover_(user),
    pendingApprovals: pendingApprovals_(user),
    leaveDays: accounts ? approvedLeaves_() : [],
    attendanceToday: attendanceToday_(user),
    users: users.map(function (u) {
      const p = publicUser_(u);
      if (user.role === 'Admin') {
        const le = linkedEmployee_(u, null, users);
        p.linkedEmployee = le ? le.name : '';
        p.linkWarning = u.employeeId && !le ? 'The chosen employee has a different name — link ignored' : '';
      }
      if (user.role !== 'Admin') return { id: p.id, name: p.name, email: p.email, phone: p.phone, designation: p.designation, role: p.role, status: p.status, photo: p.photo };
      return p;
    }),
  };
}

function saveRecord_(user, table, rec, newId) {
  const def = SCHEMA[table];
  if (!def || !def.editable) throw err_('Invalid table');
  needRole_(user, WRITE_ROLES);
  rec = sanitize_(table, rec || {});
  if ((table === 'EmployeeExpenses' || table === 'SalaryAdvances' || table === 'ExpensePayments') && /^\d{4}-\d{2}-\d{2}$/.test(String(rec.date || ''))) {
    // Month = the 10th–9th salary month of the date (a conveyance payment: the month before it is paid),
    // unless Admin / accountant chose another one.
    const auto = table === 'ExpensePayments' ? workMonthOf_(rec.date) : cycleOf_(rec.date);
    if (!/^\d{4}-\d{2}$/.test(String(rec.salaryMonth || ''))) rec.salaryMonth = auto;
    rec.monthSet = rec.salaryMonth !== auto ? '1' : '';
    const ref = (String(rec.notes || '').match(/Day Book (DB-[\w-]+)/) || [])[1];
    if (ref) setMonthOverride_(user, ref, rec.monthSet ? rec.salaryMonth : '');
  }
  (def.required || []).forEach(function (k) {
    if (rec[k] === '' || rec[k] === undefined || rec[k] === null) throw err_('Missing field: ' + k);
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    Object.keys(def.refs || {}).forEach(function (k) {
      if (!rec[k]) return;
      const exists = readTable_(def.refs[k]).some(function (r) { return r.id === rec[k]; });
      if (!exists) throw err_('Linked ' + def.refs[k] + ' record not found');
    });

    const sh = sheet_(table);
    const values = sh.getDataRange().getValues();
    const headers = values[0].map(String);
    const types = types_(table);
    const idCol = headers.indexOf('id');
    const now = new Date().toISOString();

    let rowIdx = -1;
    if (rec.id) {
      for (let i = 1; i < values.length; i++) {
        if (String(values[i][idCol]) === String(rec.id)) { rowIdx = i; break; }
      }
      if (rowIdx < 0) throw err_('Record not found (it may have been deleted)');
    }
    // A new record carries an id made by the browser, so a retry after a lost
    // connection finds the first save instead of adding the entry twice.
    newId = String(newId || '');
    if (!rec.id && new RegExp('^' + def.prefix + '-\\d{6}-[A-Z0-9]{6}$').test(newId)) {
      for (let i = 1; i < values.length; i++) {
        if (String(values[i][idCol]) === newId) return { record: rowToObj_(headers, values[i], types), repeated: true };
      }
    } else newId = '';

    if (def.unique) {
      const clash = readTable_(table).some(function (r) {
        return r.id !== rec.id && def.unique.every(function (k) { return String(r[k]) === String(rec[k]); });
      });
      if (clash) throw err_('A record for this ' + def.unique.join(' + ') + ' already exists — edit that one instead');
    }

    if (rowIdx < 0) {
      rec.id = newId || newId_(def.prefix);
      rec.createdBy = user.email;
      rec.createdAt = now;
      if (table === 'Clients' && !rec.clientCode) rec.clientCode = nextCode_(values, headers, 'clientCode', 'UL-C-');
      if (table === 'Employees' && !rec.empCode) rec.empCode = nextCode_(values, headers, 'empCode', 'UL-E-');
    } else {
      const old = rowToObj_(headers, values[rowIdx], types);
      rec.createdBy = old.createdBy;
      rec.createdAt = old.createdAt;
    }
    rec.updatedBy = user.email;
    rec.updatedAt = now;

    const row = headers.map(function (k, j) {
      if (k in rec) return toCell_(rec[k], types[k]);
      return rowIdx >= 0 ? values[rowIdx][j] : '';
    });
    writeRow_(sh, rowIdx >= 0 ? rowIdx + 1 : values.length + 1, headers, types, row);
    if (table === 'Employees' && rec.designation) syncDesignation_(user, '', rec.id, rec.designation);
    audit_(user, rowIdx < 0 ? 'create' : 'update', table, rec.id, summary_(rec));
    if (rowIdx < 0) notifyRecord_(table, rowToObj_(headers, row, types));
    else if (['SalaryPayments', 'SalaryAdvances', 'EmployeeExpenses'].indexOf(table) >= 0) notifyRecord_(table, rowToObj_(headers, row, types), true);
    mirror_(table, rowToObj_(headers, row, types), 'upsert');
    return { record: rowToObj_(headers, row, types) };
  } finally {
    lock.releaseLock();
  }
}

function removeRecord_(user, table, id) {
  const def = SCHEMA[table];
  if (!def || !def.editable) throw err_('Invalid table');
  needRole_(user, WRITE_ROLES);
  (CHILDREN[table] || []).forEach(function (c) {
    const n = readTable_(c[0]).filter(function (r) { return r[c[1]] === id; }).length;
    if (n) throw err_('Cannot delete: ' + n + ' linked ' + c[0] + ' record(s) exist. Delete them first or mark this record inactive.');
  });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_(table);
    const values = sh.getDataRange().getValues();
    const headers = values[0].map(String);
    const idCol = headers.indexOf('id');
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][idCol]) === String(id)) {
        const old = rowToObj_(headers, values[i], types_(table));
        sh.deleteRow(i + 1);
        audit_(user, 'delete', table, id, summary_(old));
        mirror_(table, old, 'delete');
        return {};
      }
    }
    throw err_('Record not found');
  } finally {
    lock.releaseLock();
  }
}

function sanitize_(table, rec) {
  const types = types_(table);
  const out = {};
  Object.keys(types).forEach(function (k) {
    if (META_FIELDS.split(' ').indexOf(k) >= 0) return;
    if (!(k in rec)) return;
    let v = rec[k];
    if (types[k] === 'number') {
      v = v === '' || v === null ? '' : Number(v);
      if (v !== '' && !isFinite(v)) throw err_('Invalid number in ' + k);
    } else if (types[k] === 'date') {
      v = String(v || '').trim();
      if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw err_('Invalid date in ' + k);
    } else if (types[k] === 'month') {
      v = String(v || '').trim();
      if (v && !/^\d{4}-\d{2}$/.test(v)) throw err_('Invalid month in ' + k);
    } else {
      v = String(v === null || v === undefined ? '' : v).trim().slice(0, 2000);
    }
    out[k] = v;
  });
  return out;
}

function summary_(rec) {
  return ['name', 'clientCode', 'date', 'salaryMonth', 'category', 'costType', 'expenseType', 'amount', 'paidAmount']
    .filter(function (k) { return rec[k] !== undefined && rec[k] !== ''; })
    .map(function (k) { return k + '=' + rec[k]; }).join(', ');
}

// ---------------------------------------------------------------------------
// Duplicates: bulk delete, and merge of duplicate clients / employees (their
// linked records are moved to the record that is kept).
// ---------------------------------------------------------------------------
const MERGE_REFS = {
  Clients: [['ClientWork', 'clientId'], ['ClientPayments', 'clientId'], ['EmployeeExpenses', 'clientId'], ['Estimates', 'clientId']],
  Employees: [['EmployeeExpenses', 'employeeId'], ['SalaryAdvances', 'employeeId'], ['SalaryPayments', 'employeeId'], ['Users', 'employeeId']],
};

function removeMany_(user, table, ids) {
  const def = SCHEMA[table];
  if (!def || !def.editable) throw err_('Invalid table');
  needRole_(user, WRITE_ROLES);
  ids = (ids || []).map(String);
  const blocked = {};
  (CHILDREN[table] || []).forEach(function (c) {
    readTable_(c[0]).forEach(function (r) { if (ids.indexOf(r[c[1]]) >= 0) blocked[r[c[1]]] = true; });
  });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let removed = 0;
  try {
    const sh = sheet_(table);
    const values = sh.getDataRange().getValues();
    const idCol = values[0].map(String).indexOf('id');
    for (let i = values.length - 1; i >= 1; i--) {
      const id = String(values[i][idCol]);
      if (ids.indexOf(id) >= 0 && !blocked[id]) { sh.deleteRow(i + 1); removed++; mirror_(table, { id: id }, 'delete'); }
    }
  } finally {
    lock.releaseLock();
  }
  audit_(user, 'delete duplicates', table, '', removed + ' rows');
  return { removed: removed, skipped: Object.keys(blocked).length };
}

function mergeRecords_(user, table, keepId, removeIds) {
  needRole_(user, WRITE_ROLES);
  if (!MERGE_REFS[table]) throw err_('Only clients and employees can be merged');
  removeIds = (removeIds || []).map(String).filter(function (id) { return id && id !== keepId; });
  if (!readTable_(table).some(function (r) { return r.id === keepId; })) throw err_('Record to keep not found');
  if (table === 'Employees') {
    const months = {};
    readTable_('SalaryPayments').forEach(function (p) {
      if (p.employeeId !== keepId && removeIds.indexOf(p.employeeId) < 0) return;
      if (months[p.salaryMonth]) throw err_('Both records have a salary payment for ' + p.salaryMonth + ' — delete one of those payments first');
      months[p.salaryMonth] = true;
    });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let moved = 0;
  try {
    MERGE_REFS[table].forEach(function (ref) {
      const sh = sheet_(ref[0]);
      const values = sh.getDataRange().getValues();
      const col = values[0].map(String).indexOf(ref[1]);
      if (col < 0 || values.length < 2) return;
      let changed = false;
      const colVals = values.slice(1).map(function (r) {
        if (removeIds.indexOf(String(r[col])) >= 0) { changed = true; moved++; return [keepId]; }
        return [r[col]];
      });
      if (changed) sh.getRange(2, col + 1, colVals.length, 1).setValues(colVals);
    });
  } finally {
    lock.releaseLock();
  }
  const r = removeMany_(user, table, removeIds);
  audit_(user, 'merge', table, keepId, 'Merged ' + removeIds.length + ' duplicate(s), moved ' + moved + ' linked rows');
  return { moved: moved, removed: r.removed };
}

// ---------------------------------------------------------------------------
// Users (Admin only)
// ---------------------------------------------------------------------------
function saveUser_(user, rec, password, sendEmail) {
  needRole_(user, ['Admin']);
  rec = rec || {};
  const email = String(rec.email || '').trim().toLowerCase();
  if (!rec.name || !email) throw err_('Name and email are required');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err_('Invalid email');
  if (ROLES.indexOf(rec.role) < 0) throw err_('Invalid role');
  const status = rec.status === 'Inactive' ? 'Inactive' : 'Active';

  const users = readTable_('Users');
  if (users.some(function (u) { return u.email.toLowerCase() === email && u.id !== rec.id; })) throw err_('A member with this email already exists');
  if (rec.id === user.id && (rec.role !== 'Admin' || status !== 'Active')) throw err_('You cannot remove your own Admin access');

  const now = new Date().toISOString();
  const patch = {
    name: String(rec.name).trim(), designation: String(rec.designation || '').trim(), email: email,
    phone: String(rec.phone || '').trim(), role: rec.role, status: status, updatedBy: user.email, updatedAt: now,
    employeeId: String(rec.employeeId || ''),
  };
  if (patch.employeeId) {
    const le = readTable_('Employees').filter(function (e) { return e.id === patch.employeeId; })[0];
    if (!le) throw err_('Linked employee not found');
    if (!sameFirstName_(le.name, patch.name)) throw err_('“' + patch.name + '” cannot be linked to the employee “' + le.name + '” — the names must match, or they would see someone else’s salary');
    const other = users.filter(function (u) { return u.employeeId === patch.employeeId && u.id !== rec.id; })[0];
    if (other) throw err_('Employee “' + le.name + '” is already linked to ' + other.name);
  }
  if (rec.id) {
    if (!users.some(function (u) { return u.id === rec.id; })) throw err_('Member not found');
    if (password) { setPassword_(patch, password); patch.mustChange = 'TRUE'; }
    patchRow_('Users', rec.id, patch);
    syncDesignation_(user, patch.employeeId, '', patch.designation);
    if (status !== 'Active' || password) endUserSessions_(rec.id);
    audit_(user, 'update', 'Users', rec.id, patch.email + ' ' + patch.role + ' ' + patch.status);
    return {};
  }
  setPassword_(patch, password);
  patch.id = newId_('US');
  patch.mustChange = 'TRUE';
  patch.createdBy = user.email;
  patch.createdAt = now;
  appendObj_('Users', patch);
  syncDesignation_(user, patch.employeeId, '', patch.designation);
  audit_(user, 'create', 'Users', patch.id, patch.email + ' ' + patch.role);
  return sendEmail ? loginMail_(user, patch, password, true) : {};
}

const DASHBOARD_URL = 'https://urbaneliving.github.io/Account-Master/';

// Email a member their login ID and one-time password. Always sent when the
// Admin ticks the box (not tied to the Notifications switches). Never throws.
function loginMail_(user, member, password, isNew) {
  try {
    if (MailApp.getRemainingDailyQuota() < 1) return { emailed: false, emailError: 'Daily email limit reached — share the password yourself' };
    const company = readSettings_().company.name || 'Urbane Living';
    MailApp.sendEmail({
      to: member.email, name: company, replyTo: user.email,
      subject: company + ' · ' + (isNew ? 'Your dashboard login' : 'Your password was reset'),
      htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:560px">' +
        '<p>Hello ' + esc_(member.name) + ',</p>' +
        '<p>' + (isNew ? 'A login has been created for you on the ' + esc_(company) + ' dashboard.' : esc_(user.name || user.email) + ' has reset your password for the ' + esc_(company) + ' dashboard.') + '</p>' +
        '<table style="border-collapse:collapse;margin:12px 0"><tr><td style="padding:4px 12px 4px 0;color:#666">Login ID</td><td><b>' + esc_(member.email) + '</b></td></tr>' +
        '<tr><td style="padding:4px 12px 4px 0;color:#666">One-time password</td><td><b style="font-family:monospace;font-size:16px">' + esc_(password) + '</b></td></tr></table>' +
        '<p><a href="' + DASHBOARD_URL + '" style="background:#c00000;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open the dashboard</a></p>' +
        '<p>After you log in you will be asked to set your own password. This one-time password then stops working.</p>' +
        '<p style="color:#888;font-size:12px;margin-top:24px">If you did not expect this email, tell ' + esc_(user.email) + '.</p></div>',
    });
    audit_(user, 'email', 'Users', member.id || '', 'Login details sent to ' + member.email);
    return { emailed: true };
  } catch (e) {
    const msg = String(e && e.message || e).slice(0, 200);
    audit_(user, 'email failed', 'Users', member.id || '', msg);
    return { emailed: false, emailError: /permission|authoriz/i.test(msg) ? 'Email is not allowed yet — in Apps Script run authorizeEmail once and allow it' : msg };
  }
}

// A member's designation and their linked employee's designation are kept the
// same, and any new designation is added to the Designations dropdown list.
function syncDesignation_(user, employeeId, fromEmployeeId, designation) {
  designation = String(designation || '').trim();
  if (!designation) return;
  if (employeeId) {
    const e = readTable_('Employees').filter(function (x) { return x.id === employeeId; })[0];
    if (e && e.designation !== designation) patchRow_('Employees', employeeId, { designation: designation });
  }
  if (fromEmployeeId) {
    readTable_('Users').filter(function (u) { return u.employeeId === fromEmployeeId && u.designation !== designation; })
      .forEach(function (u) { patchRow_('Users', u.id, { designation: designation }); });
  }
  const list = readSettings_().lists.designations || [];
  if (list.indexOf(designation) < 0) writeSettings_(user, [['list.designations', list.concat([designation])]]);
}

function resetPassword_(user, id, password, sendEmail) {
  needRole_(user, ['Admin']);
  const member = readTable_('Users').filter(function (u) { return u.id === id; })[0];
  if (!member) throw err_('Member not found');
  const patch = {};
  setPassword_(patch, password);
  patch.mustChange = 'TRUE';
  patch.updatedBy = user.email;
  patch.updatedAt = new Date().toISOString();
  patchRow_('Users', id, patch);
  endUserSessions_(id);
  audit_(user, 'password', 'Users', id, 'Password reset by admin');
  return sendEmail ? loginMail_(user, member, password, false) : {};
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
// Per-request memory: the spreadsheet is opened once, settings are read once
// (until they are written), and a read-only request reads each tab once.
let SS_ = null;
let SETTINGS_MEMO_ = null;
let TABLE_MEMO_ = null;
function resetMemo_() { SS_ = null; SETTINGS_MEMO_ = null; TABLE_MEMO_ = null; }

function readSettings_() {
  if (!SETTINGS_MEMO_) SETTINGS_MEMO_ = JSON.stringify(readSettingsRaw_());
  return JSON.parse(SETTINGS_MEMO_);
}

function readSettingsRaw_() {
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  readTable_('Settings').forEach(function (r) {
    try {
      const v = JSON.parse(r.value);
      if (r.key === 'company') s.company = Object.assign(s.company, v);
      else if (r.key === 'employeeSource') s.employeeSource = v;
      else if (r.key === 'attendance') s.attendance = Object.assign(s.attendance, v);
      else if (r.key === 'mirror') s.mirror = Object.assign(s.mirror, v, { readEnabled: true, enabled: true }); // both ways, always
      else if (r.key === 'dayBookRules' && Array.isArray(v)) { s.dayBookRules = v; s.dayBookRulesCustom = true; }
      else if (r.key === 'estimateCounter') s.estimateCounter = Number(v) || s.estimateCounter;
      else if (r.key === 'estimateTemplate') s.estimateTemplate = v;
      else if ((r.key === 'imports' || r.key === 'hiddenTabs' || r.key === 'leaveApprovers') && Array.isArray(v)) s[r.key] = v;
      else if (r.key === 'accountOpening' && v && typeof v === 'object') s.accountOpening = v;
      else if (r.key === 'notifications') s.notifications = Object.assign(s.notifications, v, { events: Object.assign(s.notifications.events, v.events || {}) });
      else if (r.key.indexOf('list.') === 0 && Array.isArray(v)) s.lists[r.key.slice(5)] = v;
    } catch (e) { /* ignore malformed values */ }
  });
  return s;
}

function saveSettings_(user, settings) {
  needRole_(user, WRITE_ROLES);
  settings = settings || {};
  const entries = [];
  if (settings.company) {
    if (user.role !== 'Admin') throw err_('Only Admin can change company settings', 'FORBIDDEN');
    const c = settings.company;
    const str = function (k, max) { return String(c[k] === undefined ? '' : c[k]).trim().slice(0, max || 300); };
    entries.push(['company', {
      name: str('name') || 'Urbane Living', perKmRate: Number(c.perKmRate) || 0, website: str('website'), gstNo: str('gstNo'),
      address: str('address'), serviceArea: str('serviceArea'), logoUrl: str('logoUrl', 500), bankName: str('bankName'),
      bankAccount: str('bankAccount'), bankIfsc: str('bankIfsc'), estimatePrefix: str('estimatePrefix', 12) || 'RFIUL',
      estimateValidDays: Number(c.estimateValidDays) || 14,
      cycleDay: c.cycleDay === '' || c.cycleDay === undefined ? 10 : Math.min(28, Math.max(0, Math.floor(Number(c.cycleDay) || 0))),
    }]);
  }
  if (settings.attendance) {
    if (user.role !== 'Admin') throw err_('Only Admin can change attendance settings', 'FORBIDDEN');
    const a = settings.attendance;
    entries.push(['attendance', {
      ipPrefixes: (a.ipPrefixes || []).map(function (x) { return String(x).trim().toLowerCase(); }).filter(String).slice(0, 20),
      startTime: /^\d{2}:\d{2}$/.test(a.startTime) ? a.startTime : '10:00',
      autoMark: a.autoMark !== false,
      geo: { enabled: !!(a.geo && a.geo.enabled), lat: Number(a.geo && a.geo.lat) || '', lng: Number(a.geo && a.geo.lng) || '', radius: Number(a.geo && a.geo.radius) || 200 },
    }]);
  }
  if ('estimateCounter' in settings) {
    if (user.role !== 'Admin') throw err_('Only Admin can change the estimate counter', 'FORBIDDEN');
    entries.push(['estimateCounter', Math.max(0, Math.floor(Number(settings.estimateCounter) || 0))]);
  }
  if (settings.mirror) {
    const m = settings.mirror;
    const id = (String(m.spreadsheetId || '').match(/\/d\/([a-zA-Z0-9-_]+)/) || [])[1] || String(m.spreadsheetId || '').trim();
    const old = readSettings_().mirror;
    const cfg = { enabled: true, readEnabled: true, expenseTabs: m.expenseTabs !== false, spreadsheetId: id, tab: String(m.tab || 'Day Book').trim().slice(0, 80) || 'Day Book', lastSync: old.lastSync || '', lastResult: old.lastResult || '' };
    if (id && (cfg.enabled || cfg.readEnabled)) mirrorSheet_(cfg);
    entries.push(['mirror', cfg]);
  }
  if ('dayBookRules' in settings) {
    entries.push(['dayBookRules', settings.dayBookRules ? settings.dayBookRules.slice(0, 300).map(cleanRule_) : null]);
  }
  if (settings.leaveApprovers) {
    if (user.role !== 'Admin') throw err_('Only Admin can change leave approvers', 'FORBIDDEN');
    entries.push(['leaveApprovers', settings.leaveApprovers.map(function (a) {
      return { email: String(a.email || '').trim().toLowerCase(), scope: a.scope === 'sales' ? 'sales' : 'all' };
    }).filter(function (a) { return /@/.test(a.email); })]);
  }
  if (settings.notifications) {
    if (user.role !== 'Admin') throw err_('Only Admin can change notifications', 'FORBIDDEN');
    const n = settings.notifications;
    const ev = {};
    Object.keys(DEFAULT_SETTINGS.notifications.events).forEach(function (k) { ev[k] = !!(n.events && n.events[k]); });
    entries.push(['notifications', {
      email: n.email !== false, events: ev,
      managers: (n.managers || []).map(function (x) { return String(x).trim().toLowerCase(); }).filter(function (x) { return /@/.test(x); }),
    }]);
  }
  if ('estimateTemplate' in settings) {
    if (user.role !== 'Admin') throw err_('Only Admin can change the estimate template', 'FORBIDDEN');
    const tpl = settings.estimateTemplate;
    if (tpl && JSON.stringify(tpl).length > 45000) throw err_('Template is too large');
    entries.push(['estimateTemplate', tpl || null]);
  }
  if (settings.accountOpening) {
    // opening balance of each bank / card on a date (to match the statement's running balance)
    const o = {};
    Object.keys(settings.accountOpening).slice(0, 20).forEach(function (k) {
      const x = settings.accountOpening[k] || {};
      const d = String(x.date || '').trim();
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw err_('Invalid opening date');
      o[String(k).slice(0, 80)] = { date: d, amount: Number(x.amount) || 0 };
    });
    entries.push(['accountOpening', o]);
  }
  if ('employeeSource' in settings) entries.push(['employeeSource', cleanSource_(settings.employeeSource, null)]);
  Object.keys(settings.lists || {}).forEach(function (k) {
    if (!(k in DEFAULT_SETTINGS.lists)) return;
    const list = (settings.lists[k] || []).map(function (x) { return String(x).trim(); }).filter(String);
    if (!list.length) throw err_('List "' + k + '" cannot be empty');
    entries.push(['list.' + k, list]);
  });

  writeSettings_(user, entries);
  audit_(user, 'update', 'Settings', '', entries.map(function (e) { return e[0]; }).join(', '));
  return { settings: readSettings_() };
}

function writeSettings_(user, entries) {
  SETTINGS_MEMO_ = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_('Settings');
    const values = sh.getDataRange().getValues();
    const now = new Date().toISOString();
    entries.forEach(function (e) {
      const row = [e[0], JSON.stringify(e[1]), user.email, now];
      let found = -1;
      for (let i = 1; i < values.length; i++) if (values[i][0] === e[0]) { found = i; break; }
      if (found >= 0) sh.getRange(found + 1, 1, 1, 4).setValues([row]);
      else { sh.appendRow(row); values.push(row); }
    });
  } finally {
    lock.releaseLock();
  }
}

const EMPLOYEE_SOURCE_FIELDS = ['name', 'designation', 'phone', 'email', 'joiningDate', 'monthlySalary', 'perKmRate', 'bankDetails', 'status'];

function cleanSource_(src, lastSync) {
  if (!src || !src.tab) return null;
  const map = {};
  EMPLOYEE_SOURCE_FIELDS.forEach(function (f) { if (src.map && src.map[f]) map[f] = String(src.map[f]); });
  if (!map.name) throw err_('Choose which column has the employee name');
  return { tab: String(src.tab), map: map, lastSync: lastSync || src.lastSync || '', lastSyncBy: src.lastSyncBy || '' };
}

// ---------------------------------------------------------------------------
// Other tabs in the spreadsheet (read-only view of data the app doesn't manage)
// ---------------------------------------------------------------------------
// The Day Book the dashboard really reads may live in the accountant's own spreadsheet:
// Sheet data shows (and edits) that one, not an old copy in the office sheet.
// The accountant's spreadsheet when the Day Book (and the employees' expense tabs) are read from it.
function otherBook_() {
  const cfg = readSettings_().mirror;
  if (!cfg.spreadsheetId) return null;
  try {
    const book = dayBookBook_(cfg, true);
    return book.getId() === ss_().getId() ? null : book;
  } catch (e) { return null; }
}
// Tabs the dashboard reads come from that file; a tab of the same name in the office sheet is an old copy.
function tabSheet_(name) {
  const other = otherBook_();
  return (other && other.getSheetByName(name)) || ss_().getSheetByName(name);
}
// Where the employees' expense tabs are read from (and dashboard expenses are written to).
function expenseBook_() { return otherBook_() || ss_(); }

function sheetTabs_(name, isAdmin) {
  const ss = ss_();
  const hidden = readSettings_().hiddenTabs;
  const other = otherBook_();
  const otherTabs = other ? other.getSheets().map(function (sh) { return sh.getName(); }) : [];
  const tabs = otherTabs.concat(ss.getSheets().map(function (sh) { return sh.getName(); }).filter(function (n) { return otherTabs.indexOf(n) < 0; }))
    .filter(function (n) { return !(n in SCHEMA) && (isAdmin || hidden.indexOf(n) < 0); });
  // the dashboard's own data, to look at (changed only through the dashboard's pages)
  const appTabs = APP_VIEW_TABS_.filter(function (n) { return ss.getSheetByName(n); });
  const all = tabs.concat(appTabs);
  if (!name || all.indexOf(name) < 0) name = tabs[0] || appTabs[0] || '';
  if (!name) return { tabs: tabs, appTabs: appTabs, name: '', rows: [] };
  const res = sheetTabRows_(tabSheet_(name));
  return Object.assign(res, { tabs: tabs, appTabs: appTabs, name: name, readOnly: appTabs.indexOf(name) >= 0, fromFile: other && otherTabs.indexOf(name) >= 0 ? other.getName() : '', oldCopy: !!(other && otherTabs.indexOf(name) >= 0 && ss.getSheetByName(name)) });
}
const APP_VIEW_TABS_ = ['SalaryPayments', 'SalaryAdvances', 'EmployeeExpenses', 'ExpensePayments', 'MoneyIn', 'MoneyOut', 'ClientPayments', 'ClientWork', 'OfficeExpenses', 'Clients', 'Attendance', 'LeaveRequests', 'Documents'];
function sheetTabRows_(sh) {
  const total = sh.getLastRow();
  const lastCol = Math.min(sh.getLastColumn(), 60);
  if (!total || !lastCol) return { rows: [], totalRows: 0 };
  const MAX = 5000, HEAD = 20;
  if (total <= MAX) return { rows: sh.getRange(1, 1, total, lastCol).getDisplayValues(), totalRows: total };
  // A long tab: the header part + the LATEST rows (new entries are at the bottom of the sheet).
  const head = sh.getRange(1, 1, HEAD, lastCol).getDisplayValues();
  const from = total - (MAX - HEAD) + 1;
  const tail = sh.getRange(from, 1, total - from + 1, lastCol).getDisplayValues();
  const rowNums = [];
  for (let i = 1; i <= HEAD; i++) rowNums.push(i);
  for (let i = from; i <= total; i++) rowNums.push(i);
  return { rows: head.concat(tail), rowNums: rowNums, totalRows: total };
}

function editableTab_(name, user) {
  name = String(name || '');
  if (!name || name in SCHEMA) throw err_('This tab cannot be edited here');
  if (user && user.role !== 'Admin' && readSettings_().hiddenTabs.indexOf(name) >= 0) throw err_('This tab is hidden by Admin', 'FORBIDDEN');
  const sh = tabSheet_(name);
  if (!sh) throw err_('Tab "' + name + '" not found');
  return sh;
}

function cleanValues_(values) {
  return (values || []).map(function (v) { return v === null || v === undefined ? '' : String(v).slice(0, 5000); });
}

// Refuse to touch a row that changed since the user loaded it (rows can shift).
function checkRow_(sh, row, original) {
  original = cleanValues_(original);
  if (!original.length) throw err_('Missing original row values');
  const cur = sh.getRange(row, 1, 1, original.length).getDisplayValues()[0];
  if (cur.join('\u0001') !== original.join('\u0001')) {
    throw err_('This row was changed in the sheet meanwhile. Press Refresh and try again.');
  }
}

function sheetRowSave_(user, name, row, values, original) {
  needRole_(user, WRITE_ROLES);
  const sh = editableTab_(name, user);
  values = cleanValues_(values);
  if (!values.length || !values.some(String)) throw err_('Row is empty');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    row = Number(row) || 0;
    const isNew = !row;
    if (isNew) {
      row = sh.getLastRow() + 1;
      if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
    } else {
      checkRow_(sh, row, original);
    }
    sh.getRange(row, 1, 1, values.length).setValues([values]);
    audit_(user, isNew ? 'create' : 'update', 'Sheet: ' + name, 'row ' + row, values.filter(String).slice(0, 6).join(' | '));
    return { row: row };
  } finally {
    lock.releaseLock();
  }
}

function sheetRowDelete_(user, name, row, original) {
  needRole_(user, WRITE_ROLES);
  const sh = editableTab_(name, user);
  row = Number(row) || 0;
  if (row < 1) throw err_('Invalid row');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    checkRow_(sh, row, original);
    sh.deleteRow(row);
    audit_(user, 'delete', 'Sheet: ' + name, 'row ' + row, cleanValues_(original).filter(String).slice(0, 6).join(' | '));
    return {};
  } finally {
    lock.releaseLock();
  }
}

function sheetAddColumn_(user, name, headerRow, label) {
  needRole_(user, WRITE_ROLES);
  const sh = editableTab_(name, user);
  label = String(label || '').trim();
  if (!label) throw err_('Column name is required');
  headerRow = Math.max(1, Number(headerRow) || 1);
  const col = sh.getLastColumn() + 1;
  sh.getRange(headerRow, col).setValue(label);
  audit_(user, 'update', 'Sheet: ' + name, 'column ' + col, 'Added column ' + label);
  return {};
}

function setHiddenTabs_(user, tabs) {
  needRole_(user, ['Admin']);
  tabs = (tabs || []).map(String).filter(String);
  writeSettings_(user, [['hiddenTabs', tabs]]);
  audit_(user, 'update', 'Settings', '', 'Hidden tabs: ' + (tabs.join(', ') || 'none'));
  return { settings: readSettings_() };
}

// ---------------------------------------------------------------------------
// Self-service: every member sees their own employee record, salary,
// advances, expenses and payments (linked by member → employee, else email).
// ---------------------------------------------------------------------------
// A member is only ever linked to an employee with the SAME first name, so a
// wrong link or a wrong email on an employee can never show (or email) one
// person's salary to someone else.
function firstName_(name) { return String(name || '').trim().toLowerCase().split(/\s+/)[0] || ''; }
function sameFirstName_(a, b) { const x = firstName_(a), y = firstName_(b); return !!x && x === y; }

function linkedEmployee_(user, emps, users) {
  emps = emps || readTable_('Employees');
  if (user.employeeId) {
    const e = emps.filter(function (x) { return x.id === user.employeeId; })[0];
    return e && sameFirstName_(e.name, user.name) ? e : null; // explicit link that doesn't match the name is ignored
  }
  // Employees another member is explicitly linked to are theirs, not this member's.
  const taken = {};
  (users || readTable_('Users')).forEach(function (u) { if (u.employeeId && u.id !== user.id) taken[u.employeeId] = true; });
  const free = emps.filter(function (x) { return !taken[x.id] && sameFirstName_(x.name, user.name); });
  const email = String(user.email).toLowerCase();
  return free.filter(function (x) { return x.email && String(x.email).toLowerCase() === email; })[0] ||
    free.filter(function (x) { return String(x.name).trim().toLowerCase() === String(user.name).trim().toLowerCase(); })[0] ||
    byFirstName_(free, user.name) || null;
}

// The one member whose own employee record this is (or null when unclear).
function memberOfEmployee_(employeeId) {
  const emps = readTable_('Employees');
  const users = readTable_('Users').filter(function (u) { return u.status === 'Active'; });
  const hits = users.filter(function (u) { const e = linkedEmployee_(u, emps, users); return e && e.id === employeeId; });
  return hits.length === 1 ? hits[0] : null;
}

// "Saban Jha" (login) ↔ "Saban Kumar Jha" (employee): same first name, and only one such employee.
function byFirstName_(emps, name) {
  const words = String(name || '').trim().toLowerCase().split(/\s+/);
  if (!words[0] || words[0].length < 3) return null;
  const hits = emps.filter(function (x) {
    const w = String(x.name).trim().toLowerCase().split(/\s+/);
    return w[0] === words[0] && (words.length < 2 || w.length < 2 || w[w.length - 1] === words[words.length - 1]);
  });
  return hits.length === 1 ? hits[0] : null;
}

function mySelf_(user) {
  const e = linkedEmployee_(user);
  if (!e) return { employee: null };
  const mine = function (t) { return readTable_(t).filter(function (r) { return r.employeeId === e.id; }).map(function (r) { const o = Object.assign({}, r); delete o.notes; return o; }); };
  return {
    employee: {
      id: e.id, empCode: e.empCode, name: e.name, designation: e.designation, phone: e.phone, email: e.email, joiningDate: e.joiningDate,
      monthlySalary: e.monthlySalary, perKmRate: e.perKmRate, status: e.status, bankDetails: e.bankDetails, settledTill: e.settledTill, salaryHistory: e.salaryHistory, leavingDate: e.leavingDate,
    },
    expenses: mine('EmployeeExpenses'), advances: mine('SalaryAdvances'), payments: mine('SalaryPayments'), expensePayments: mine('ExpensePayments'), moneyIn: mine('MoneyIn'), moneyOut: mine('MoneyOut'),
    salarySheet: (function () {
      const all = salarySheetMonths_(); const key = String(e.name).trim().split(/\s+/)[0].toLowerCase(); const out = {};
      Object.keys(all).forEach(function (mo) { if (all[mo][key]) { const o = {}; o[key] = all[mo][key]; out[mo] = o; } });
      return out;
    })(),
    leaveDays: approvedLeaves_().filter(function (l) { return l.employeeId === e.id; }),
    salaryLines: salaryLines_(e.id),
  };
}

function settingJson_(key, dflt) {
  const row = readTable_('Settings').filter(function (r) { return r.key === key; })[0];
  try { return row ? JSON.parse(row.value) || dflt : dflt; } catch (e) { return dflt; }
}

// Each Day Book payment to an employee (salary, conveyance, part payments): one
// row per payment, so the employee page can list them with dates and words.
function salaryLines_(employeeId) {
  const overrides = settingJson_('monthOverrides', {});
  const pays = {};
  readTable_('SalaryPayments').forEach(function (p) { pays[p.id] = p; });
  const out = [];
  readTable_('DayBookLinks').forEach(function (l) {
    if (l.kind !== 'salary') return;
    let parts = [{ t: l.recordTable, id: l.recordId, a: Number(l.amount) }];
    if (l.recordTable === 'MULTI') { try { parts = JSON.parse(l.recordId); } catch (e) { parts = []; } }
    parts.forEach(function (pt) {
      const p = pt.t === 'SalaryPayments' && pays[pt.id];
      if (!p || (employeeId && p.employeeId !== employeeId)) return;
      out.push({ ref: l.id, employeeId: p.employeeId, salaryMonth: p.salaryMonth, date: l.date, amount: Number(pt.a) || 0, note: l.note || '', manual: !!overrides[l.id] });
    });
  });
  return out;
}

// The accountant's Salary Sheet, month by month: { 'yyyy-MM': { firstname: { salary, absent, advance, pay } } }
function salarySheetMonths_() {
  const row = readTable_('Settings').filter(function (r) { return r.key === 'salarySheet'; })[0];
  try { return row ? JSON.parse(row.value) || {} : {}; } catch (e) { return {}; }
}

// Approved leaves (not "Work from site"), with the employee they belong to.
function approvedLeaves_() {
  const leaves = readTable_('LeaveRequests').filter(function (r) { return r.status === 'Approved' && r.type !== 'Work from site'; });
  if (!leaves.length) return [];
  const users = {};
  readTable_('Users').forEach(function (u) { users[String(u.email).toLowerCase()] = u; });
  const cache = {};
  return leaves.map(function (r) {
    const em = String(r.email).toLowerCase();
    if (!(em in cache)) { const u = users[em]; const e = u ? linkedEmployee_(u) : null; cache[em] = e ? e.id : ''; }
    return { employeeId: cache[em], fromDate: r.fromDate, toDate: r.toDate, days: Number(r.days) || 0, type: r.type };
  }).filter(function (l) { return l.employeeId; });
}

function setPhoto_(user, photo) {
  photo = String(photo || '');
  if (photo && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) throw err_('Invalid image');
  if (photo.length > 45000) throw err_('Photo is too large — choose a smaller image');
  patchRow_('Users', user.id, { photo: photo, updatedBy: user.email, updatedAt: new Date().toISOString() });
  audit_(user, 'update', 'Users', user.id, photo ? 'Changed profile photo' : 'Removed profile photo');
  return { photo: photo };
}

// ---------------------------------------------------------------------------
// Estimates. Each save is a row: version 1 is the original, later versions are
// updates (history is kept). Sections/specs/terms are stored as JSON in "data".
// ---------------------------------------------------------------------------
function canSeeAllEstimates_(user) { return user.role === 'Admin' || isApprover_(user); }

function estimateOwner_(rows, estimateNo) {
  const orig = rows.filter(function (r) { return r.estimateNo === estimateNo; })
    .sort(function (a, b) { return Number(a.version) - Number(b.version); })[0];
  return orig ? String(orig.createdBy).toLowerCase() : '';
}

function canEditEstimate_(user, rows, estimateNo) {
  return user.role === 'Admin' || estimateOwner_(rows, estimateNo) === String(user.email).toLowerCase();
}

function estimatesList_(user) {
  const rows = readTable_('Estimates');
  const me = String(user.email).toLowerCase();
  const mine = {};
  rows.forEach(function (r) { if (estimateOwner_(rows, r.estimateNo) === me) mine[r.estimateNo] = true; });
  return rows.filter(function (r) { return canSeeAllEstimates_(user) || mine[r.estimateNo]; }).map(function (r) {
    const o = Object.assign({}, r);
    delete o.data;
    delete o.logs;
    o.isOriginal = isTrue_(r.isOriginal);
    o.version = Number(r.version) || 1;
    return o;
  });
}

function estimateGet_(user, id) {
  const rows = readTable_('Estimates');
  const r = rows.filter(function (x) { return x.id === id; })[0];
  if (!r) throw err_('Estimate not found');
  if (!canSeeAllEstimates_(user) && estimateOwner_(rows, r.estimateNo) !== String(user.email).toLowerCase()) throw err_('You can only open your own estimates', 'FORBIDDEN');
  const o = Object.assign({}, r);
  try { o.data = JSON.parse(r.data || '{}'); } catch (e) { o.data = {}; }
  try { o.logs = JSON.parse(r.logs || '[]'); } catch (e) { o.logs = []; }
  o.isOriginal = isTrue_(r.isOriginal);
  o.version = Number(r.version) || 1;
  return o;
}

function estimateTotal_(sections) {
  return (sections || []).reduce(function (a, s) {
    return a + (s.items || []).reduce(function (b, i) { return b + (parseFloat(i.amount) || 0); }, 0);
  }, 0);
}

function cleanEstimateData_(d) {
  d = d || {};
  const txt = function (v, max) { return String(v === null || v === undefined ? '' : v).slice(0, max || 5000); };
  return {
    sections: (d.sections || []).slice(0, 60).map(function (s) {
      return { title: txt(s.title, 300), items: (s.items || []).slice(0, 60).map(function (i) {
        return { name: txt(i.name), area: txt(i.area, 40), unit: txt(i.unit, 20), amount: txt(i.amount, 20) };
      }) };
    }),
    specs: (d.specs || []).slice(0, 60).map(function (x) { return { cat: txt(x.cat, 200), detail: txt(x.detail, 2000) }; }),
    terms: (d.terms || []).slice(0, 60).map(function (x) { return { label: txt(x.label, 4), text: txt(x.text, 2000) }; }),
  };
}

function estimateSave_(user, rec, mode) {
  rec = rec || {};
  const client = rec.client || {};
  const clientName = String(client.name || '').trim();
  if (!clientName) throw err_('Client name is required');
  const data = cleanEstimateData_(rec.data);
  const dataJson = JSON.stringify(data);
  if (dataJson.length > 45000) throw err_('This estimate is too long to save (over 45,000 characters). Shorten some descriptions.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const rows = readTable_('Estimates');
    const settings = readSettings_();
    const now = new Date();
    const stamp = now.toISOString();
    const by = user.email;
    let o;
    const newLogs = (rec.newLogs || []).slice(0, 50).map(function (l) { return { time: stamp, user: by, action: String(l).slice(0, 200) }; });
    if (mode === 'new') {
      const counter = (Number(settings.estimateCounter) || 0) + 1;
      writeSettings_(user, [['estimateCounter', counter]]);
      const estimateNo = (settings.company.estimatePrefix || 'RFIUL') + Utilities.formatDate(now, TZ, 'MMdd') + counter;
      o = { id: newId_('ES'), estimateNo: estimateNo, version: 1, isOriginal: 'TRUE', status: 'Draft', clientId: '' };
      newLogs.unshift({ time: stamp, user: by, action: 'Saved original estimate ' + estimateNo });
      o.logs = JSON.stringify(newLogs);
    } else {
      const no = String(rec.estimateNo || '');
      const versions = rows.filter(function (r) { return r.estimateNo === no; });
      if (!versions.length) throw err_('Estimate ' + no + ' not found');
      if (!canEditEstimate_(user, rows, no)) throw err_('Only the person who created this estimate, or an Admin, can update it', 'FORBIDDEN');
      const latest = versions.sort(function (a, b) { return Number(b.version) - Number(a.version); })[0];
      let prevLogs = [];
      try { prevLogs = JSON.parse(latest.logs || '[]'); } catch (e) { /* ignore */ }
      const version = Number(latest.version) + 1;
      newLogs.unshift({ time: stamp, user: by, action: 'Updated to V' + version });
      o = { id: newId_('ES'), estimateNo: no, version: version, isOriginal: 'FALSE', status: latest.status || 'Draft', clientId: latest.clientId || '' };
      o.logs = JSON.stringify(newLogs.concat(prevLogs).slice(0, 300));
    }
    Object.assign(o, {
      estimateDate: /^\d{4}-\d{2}-\d{2}$/.test(rec.estimateDate || '') ? rec.estimateDate : Utilities.formatDate(now, TZ, 'yyyy-MM-dd'),
      clientName: clientName.slice(0, 200), clientPhone: String(client.phone || '').trim().slice(0, 40), clientAddress: String(client.address || '').trim().slice(0, 500),
      grandTotal: estimateTotal_(data.sections), data: dataJson,
      createdBy: by, createdAt: stamp, updatedBy: by, updatedAt: stamp,
    });
    if (mode !== 'new') {
      const orig = rows.filter(function (r) { return r.estimateNo === o.estimateNo; }).sort(function (a, b) { return Number(a.version) - Number(b.version); })[0];
      o.createdBy = orig.createdBy;
    }
    appendObj_('Estimates', o);
    audit_(user, mode === 'new' ? 'create' : 'update', 'Estimates', o.estimateNo, 'V' + o.version + ' ' + o.clientName + ' ' + o.grandTotal);
    return { record: estimateGet_(user, o.id), estimates: estimatesList_(user) };
  } finally {
    lock.releaseLock();
  }
}

function estimateDelete_(user, id) {
  const rows = readTable_('Estimates');
  const r = rows.filter(function (x) { return x.id === id; })[0];
  if (!r) throw err_('Estimate not found');
  if (!canEditEstimate_(user, rows, r.estimateNo)) throw err_('Only the person who created this estimate, or an Admin, can delete it', 'FORBIDDEN');
  const sh = sheet_('Estimates');
  const values = sh.getDataRange().getValues();
  const idCol = values[0].map(String).indexOf('id');
  for (let i = values.length - 1; i >= 1; i--) {
    if (String(values[i][idCol]) === id) { sh.deleteRow(i + 1); break; }
  }
  audit_(user, 'delete', 'Estimates', r.estimateNo, 'V' + r.version + ' ' + r.clientName);
  return { estimates: estimatesList_(user) };
}

function setEstimateFields_(estimateNo, patch) {
  readTable_('Estimates').filter(function (r) { return r.estimateNo === estimateNo; }).forEach(function (r) { patchRow_('Estimates', r.id, patch); });
}

function estimateStatus_(user, estimateNo, status) {
  if (['Draft', 'For approval', 'Sent', 'Approved', 'Rejected'].indexOf(status) < 0) throw err_('Invalid status');
  const rows = readTable_('Estimates');
  if (!canEditEstimate_(user, rows, estimateNo) && WRITE_ROLES.indexOf(user.role) < 0 && !isApprover_(user)) throw err_('You cannot change this estimate', 'FORBIDDEN');
  if ((status === 'Approved' || status === 'Rejected') && !isApprover_(user)) throw err_('Only the VP Sales or an Admin can approve or reject — choose “For approval”', 'FORBIDDEN');
  setEstimateFields_(estimateNo, { status: status, updatedBy: user.email, updatedAt: new Date().toISOString() });
  if (status === 'For approval') {
    const est = rows.filter(function (r) { return r.estimateNo === estimateNo; }).sort(function (a, b) { return Number(b.version) - Number(a.version); })[0] || {};
    notify_('approval', approverEmails_(user.email), 'Approval needed · Estimate ' + estimateNo + ' · ' + (est.clientName || ''),
      '<p><b>' + esc_(user.name) + '</b> sent estimate <b>' + esc_(estimateNo) + '</b> for <b>' + esc_(est.clientName || '') + '</b> for approval.</p>' +
      '<p><a href="' + DASHBOARD_URL + '#/estimates" style="background:#c00000;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open in the dashboard</a></p>');
  }
  if (status === 'Rejected') notify_('approval', [estimateOwner_(rows, estimateNo)], 'Estimate rejected · ' + estimateNo, '<p>Estimate <b>' + esc_(estimateNo) + '</b> was marked <b>Rejected</b> by ' + esc_(user.name) + '.</p>');
  if (status === 'Approved') {
    const latest = readTable_('Estimates').filter(function (r) { return r.estimateNo === estimateNo; }).sort(function (a, b) { return Number(b.version) - Number(a.version); })[0];
    notify_('estimateApproved', managers_().concat([estimateOwner_(rows, estimateNo)]), 'Estimate approved · ' + estimateNo + ' · ' + latest.clientName,
      '<p>Estimate <b>' + esc_(estimateNo) + '</b> for <b>' + esc_(latest.clientName) + '</b> (' + inr_(latest.grandTotal) + ') was marked <b>Approved</b> by ' + esc_(user.name) + '.</p>');
  }
  audit_(user, 'update', 'Estimates', estimateNo, 'Status ' + status);
  return { estimates: estimatesList_(user) };
}

function estimateToClient_(user, estimateNo) {
  needRole_(user, WRITE_ROLES);
  const versions = readTable_('Estimates').filter(function (r) { return r.estimateNo === estimateNo; })
    .sort(function (a, b) { return Number(b.version) - Number(a.version); });
  if (!versions.length) throw err_('Estimate not found');
  const latest = versions[0];
  if (latest.clientId && readTable_('Clients').some(function (c) { return c.id === latest.clientId; })) throw err_('This estimate is already linked to a client');
  const saved = saveRecord_(user, 'Clients', {
    name: latest.clientName, phone: latest.clientPhone, siteAddress: latest.clientAddress, estimateRef: estimateNo,
    approvedAmount: Number(latest.grandTotal) || '', startDate: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), status: 'Ongoing',
    notes: 'Created from estimate ' + estimateNo + ' V' + latest.version,
  }).record;
  setEstimateFields_(estimateNo, { clientId: saved.id, status: 'Approved', updatedBy: user.email, updatedAt: new Date().toISOString() });
  return { client: saved, estimates: estimatesList_(user) };
}

// One-time copy of estimates from the old Firebase estimate page.
function estimateImport_(user, records) {
  needRole_(user, ['Admin']);
  const rows = readTable_('Estimates');
  const have = {};
  rows.forEach(function (r) { have[r.estimateNo + '#' + r.version] = true; });
  const settings = readSettings_();
  let maxCounter = Number(settings.estimateCounter) || 0;
  const out = [];
  (records || []).forEach(function (r) {
    const no = String(r.estimateNo || '').trim();
    const version = Math.max(1, Number(r.version) || 1);
    if (!no || have[no + '#' + version]) return;
    have[no + '#' + version] = true;
    const data = cleanEstimateData_(r);
    const dm = String(r.estimateDate || '').match(/^(\d{2})-(\d{2})-(\d{4})$/);
    const m = no.match(/(\d+)$/);
    if (m && m[1].length > 4) maxCounter = Math.max(maxCounter, Number(m[1].slice(4)) || 0);
    out.push({
      id: newId_('ES'), estimateNo: no, version: version, isOriginal: version === 1 ? 'TRUE' : 'FALSE',
      estimateDate: dm ? dm[3] + '-' + dm[2] + '-' + dm[1] : '', clientName: String((r.client || {}).name || 'Unnamed').slice(0, 200),
      clientPhone: '', clientAddress: String((r.client || {}).address || '').slice(0, 500), grandTotal: estimateTotal_(data.sections),
      status: 'Sent', clientId: '', data: JSON.stringify(data),
      logs: JSON.stringify((r.editLogs || []).slice(0, 200).map(function (l) { return { time: l.date || l.time || '', user: l.user_id || '', action: String(l.action || '').slice(0, 200) }; })),
      createdBy: String(r.createdBy || user.email), createdAt: String(r.updatedAt || new Date().toISOString()),
      updatedBy: String(r.updatedBy || r.createdBy || user.email), updatedAt: String(r.updatedAt || new Date().toISOString()),
    });
  });
  appendRows_('Estimates', out);
  if (maxCounter > (Number(settings.estimateCounter) || 0)) writeSettings_(user, [['estimateCounter', maxCounter]]);
  audit_(user, 'import', 'Estimates', '', out.length + ' estimates from the old estimate page');
  return { imported: out.length, estimates: estimatesList_(user) };
}

// ---------------------------------------------------------------------------
// Documents (estimates, approved designs, agreements, site photos) are kept in
// a private Google Drive folder of the script owner and served through the API.
// A document belongs to a client and/or an estimate; staff can attach files to
// their own estimates, and they show on the client once the estimate is linked.
// ---------------------------------------------------------------------------
function canSeeEstimateNo_(user, estimateNo) {
  if (canSeeAllEstimates_(user)) return true;
  return estimateOwner_(readTable_('Estimates'), estimateNo) === String(user.email).toLowerCase();
}

function clientEstimateNos_(clientId) {
  const c = readTable_('Clients').filter(function (x) { return x.id === clientId; })[0];
  const nos = {};
  if (c && c.estimateRef) nos[c.estimateRef] = true;
  readTable_('Estimates').forEach(function (e) { if (e.clientId === clientId) nos[e.estimateNo] = true; });
  return nos;
}

function docList_(user, clientId, estimateNo) {
  const docs = readTable_('Documents');
  if (clientId) {
    const nos = clientEstimateNos_(clientId);
    return docs.filter(function (d) { return d.clientId === clientId || (d.estimateNo && nos[d.estimateNo]); });
  }
  if (!estimateNo || !canSeeEstimateNo_(user, estimateNo)) throw err_('You cannot see this estimate', 'FORBIDDEN');
  return docs.filter(function (d) { return d.estimateNo === estimateNo; });
}

function docsFolder_() {
  return drive_(function () {
    const it = DriveApp.getFoldersByName(DOCS_FOLDER);
    return it.hasNext() ? it.next() : DriveApp.createFolder(DOCS_FOLDER);
  });
}

// Google Drive needs a one-time "Allow" by the owner of this Apps Script.
// Without it, say plainly what to do instead of Google's long message.
const DRIVE_HELP = 'Google Drive is not allowed yet, so files cannot be saved. The owner of the Apps Script must do this once: open Apps Script → choose "authorizeDrive" at the top → Run → Allow. Then Deploy → Manage deployments → ✏️ → New version → Deploy.';
function drive_(fn) {
  try { return fn(); } catch (e) {
    if (/permission|authoriz|drive\.readonly|auth\/drive/i.test(String(e && e.message || e))) throw err_(DRIVE_HELP, 'DRIVE_AUTH');
    throw e;
  }
}

const BILL_TABLES = ['OfficeExpenses', 'ClientWork', 'EmployeeExpenses'];

function docUpload_(user, req) {
  const clientId = String(req.clientId || '');
  const estimateNo = String(req.estimateNo || '');
  const recordTable = BILL_TABLES.indexOf(req.recordTable) >= 0 ? req.recordTable : '';
  const recordId = recordTable ? String(req.recordId || '') : '';
  if (recordTable) {
    needRole_(user, WRITE_ROLES);
    if (!readTable_(recordTable).some(function (r) { return r.id === recordId; })) throw err_('Save the entry first, then add its bill');
  } else if (clientId) {
    if (!readTable_('Clients').some(function (c) { return c.id === clientId; })) throw err_('Client not found');
    if (WRITE_ROLES.indexOf(user.role) < 0 && /bill|invoice/i.test(String(req.kind || ''))) throw err_('Bills are added by Admin or the accountant', 'FORBIDDEN');
  } else if (estimateNo) {
    if (!canSeeEstimateNo_(user, estimateNo) || !readTable_('Estimates').some(function (e) { return e.estimateNo === estimateNo; })) throw err_('You cannot add files to this estimate', 'FORBIDDEN');
  } else throw err_('Choose a client or an estimate');
  const name = String(req.name || 'file').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 150);
  const mime = String(req.mime || 'application/octet-stream').slice(0, 100);
  if (!/^(application\/pdf|image\/|application\/(msword|vnd\.)|text\/plain)/.test(mime)) throw err_('Only PDF, images and Office files can be uploaded');
  const bytes = Utilities.base64Decode(String(req.data || ''));
  if (!bytes.length) throw err_('The file is empty');
  if (bytes.length > MAX_DOC_BYTES) throw err_('File is larger than 10 MB');
  const file = docsFolder_().createFile(Utilities.newBlob(bytes, mime, name));
  const now = new Date().toISOString();
  const o = {
    id: newId_('DC'), clientId: clientId, estimateNo: estimateNo, recordTable: recordTable, recordId: recordId, kind: String(req.kind || 'Other').slice(0, 40), name: name, mime: mime,
    size: bytes.length, fileId: file.getId(), notes: String(req.notes || '').slice(0, 300),
    status: APPROVAL_KINDS.indexOf(String(req.kind)) >= 0 && !recordTable ? (isApprover_(user) ? 'Approved' : 'Pending') : '',
    decidedBy: '', decidedAt: '', decisionNote: '',
    createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now,
  };
  appendObj_('Documents', o);
  if (recordTable) patchRow_(recordTable, recordId, { billFile: o.id, updatedBy: user.email, updatedAt: now });
  if (o.status === 'Pending') {
    const c = clientId ? readTable_('Clients').filter(function (x) { return x.id === clientId; })[0] || {} : {};
    const where = clientId ? (c.name || 'client') : 'estimate ' + estimateNo;
    const link = DASHBOARD_URL + (clientId ? '#/clients/' + clientId : '#/estimates');
    notify_('approval', approverEmails_(user.email), 'Approval needed · ' + o.kind + ' · ' + where,
      '<p><b>' + esc_(user.name) + '</b> uploaded <b>' + esc_(o.kind) + '</b> “' + esc_(name) + '” for <b>' + esc_(where) + '</b>' + (o.notes ? ' — ' + esc_(o.notes) : '') + '.</p>' +
      '<p>Please review it and approve or reject it for the final go-ahead.</p><p><a href="' + link + '" style="background:#c00000;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open in the dashboard</a></p>');
  }
  audit_(user, 'upload', 'Documents', o.id, o.kind + ': ' + name + (recordTable ? ' (' + recordTable + ' ' + recordId + ')' : clientId ? ' (client)' : ' (estimate ' + estimateNo + ')'));
  return { doc: o };
}

function docFind_(user, id) {
  const d = readTable_('Documents').filter(function (x) { return x.id === id; })[0];
  if (!d) throw err_('Document not found');
  let ok = ACCOUNTS_ROLES.indexOf(user.role) >= 0 || (d.estimateNo && canSeeEstimateNo_(user, d.estimateNo)) || String(d.createdBy).toLowerCase() === String(user.email).toLowerCase() ||
    (d.clientId && !d.recordTable && !/bill|invoice/i.test(d.kind));
  if (!ok && d.recordTable === 'EmployeeExpenses') {
    const me = linkedEmployee_(user);
    ok = !!me && readTable_('EmployeeExpenses').some(function (x) { return x.id === d.recordId && x.employeeId === me.id; });
  }
  if (!ok) throw err_('You cannot open this document', 'FORBIDDEN');
  return d;
}

function docGet_(user, id) {
  const d = docFind_(user, id);
  const blob = drive_(function () { return DriveApp.getFileById(d.fileId).getBlob(); });
  return { name: d.name, mime: d.mime, data: Utilities.base64Encode(blob.getBytes()) };
}

function docDecide_(user, id, decision, note) {
  if (!isApprover_(user)) throw err_('Only the VP Sales or an Admin can approve', 'FORBIDDEN');
  if (['Approved', 'Rejected'].indexOf(decision) < 0) throw err_('Invalid decision');
  const d = docFind_(user, id);
  const now = new Date().toISOString();
  patchRow_('Documents', id, { status: decision, decidedBy: user.email, decidedAt: now, decisionNote: String(note || '').slice(0, 300), updatedBy: user.email, updatedAt: now });
  const c = d.clientId ? readTable_('Clients').filter(function (x) { return x.id === d.clientId; })[0] || {} : {};
  const where = d.clientId ? (c.name || 'client') : 'estimate ' + d.estimateNo;
  notify_('approval', [d.createdBy], d.kind + ' ' + decision.toLowerCase() + ' · ' + where,
    '<p>Your <b>' + esc_(d.kind) + '</b> “' + esc_(d.name) + '” for <b>' + esc_(where) + '</b> was <b>' + decision.toLowerCase() + '</b> by ' + esc_(user.name) + '.</p>' + (note ? '<p>Note: ' + esc_(note) + '</p>' : '') +
    '<p><a href="' + DASHBOARD_URL + (d.clientId ? '#/clients/' + d.clientId : '#/estimates') + '">Open in the dashboard</a></p>');
  audit_(user, 'approval', 'Documents', id, decision + ': ' + d.kind + ' ' + d.name);
  return { doc: Object.assign(d, { status: decision, decidedBy: user.email, decidedAt: now, decisionNote: String(note || '') }), pending: pendingApprovals_(user) };
}

// What is waiting for this approver: design / estimate files, and estimates sent for approval.
function pendingApprovals_(user) {
  if (!isApprover_(user)) return [];
  const clients = {};
  readTable_('Clients').forEach(function (c) { clients[c.id] = c.name; });
  const docs = readTable_('Documents').filter(function (d) { return d.status === 'Pending' && String(d.createdBy).toLowerCase() !== String(user.email).toLowerCase(); })
    .map(function (d) { return { type: 'file', id: d.id, kind: d.kind, name: d.name, clientId: d.clientId, client: clients[d.clientId] || d.estimateNo || '', by: d.createdBy, at: d.createdAt, notes: d.notes }; });
  const latest = {};
  readTable_('Estimates').forEach(function (r) { if (!latest[r.estimateNo] || Number(r.version) > Number(latest[r.estimateNo].version)) latest[r.estimateNo] = r; });
  const ests = Object.keys(latest).map(function (k) { return latest[k]; }).filter(function (r) { return r.status === 'For approval'; })
    .map(function (r) { return { type: 'estimate', id: r.id, kind: 'Estimate', name: r.estimateNo, clientId: r.clientId || '', client: r.clientName, by: r.createdBy, at: r.updatedAt || r.createdAt, notes: '' }; });
  return docs.concat(ests).sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
}

function docDelete_(user, id) {
  const d = docFind_(user, id);
  if (WRITE_ROLES.indexOf(user.role) < 0 && String(d.createdBy).toLowerCase() !== String(user.email).toLowerCase()) throw err_('Only the person who uploaded it, or Admin/Accountant, can delete it', 'FORBIDDEN');
  try { DriveApp.getFileById(d.fileId).setTrashed(true); } catch (e) { if (/permission|authoriz/i.test(String(e && e.message || e))) throw err_(DRIVE_HELP, 'DRIVE_AUTH'); /* else already gone */ }
  const sh = sheet_('Documents');
  const values = sh.getDataRange().getValues();
  const idCol = values[0].map(String).indexOf('id');
  for (let i = values.length - 1; i >= 1; i--) if (String(values[i][idCol]) === id) { sh.deleteRow(i + 1); break; }
  audit_(user, 'delete', 'Documents', id, d.kind + ': ' + d.name);
  return {};
}

function estimateLinkClient_(user, estimateNo, clientId) {
  needRole_(user, WRITE_ROLES);
  const versions = readTable_('Estimates').filter(function (r) { return r.estimateNo === estimateNo; })
    .sort(function (a, b) { return Number(b.version) - Number(a.version); });
  if (!versions.length) throw err_('Estimate not found');
  const c = readTable_('Clients').filter(function (x) { return x.id === clientId; })[0];
  if (!c) throw err_('Client not found');
  setEstimateFields_(estimateNo, { clientId: clientId, updatedBy: user.email, updatedAt: new Date().toISOString() });
  const patch = {};
  if (!c.estimateRef) patch.estimateRef = estimateNo;
  if (!Number(c.approvedAmount) && Number(versions[0].grandTotal)) patch.approvedAmount = Number(versions[0].grandTotal);
  if (Object.keys(patch).length) patchRow_('Clients', clientId, Object.assign(patch, { updatedBy: user.email, updatedAt: new Date().toISOString() }));
  audit_(user, 'update', 'Estimates', estimateNo, 'Linked to client ' + c.name);
  return { estimates: estimatesList_(user), client: readTable_('Clients').filter(function (x) { return x.id === clientId; })[0] };
}

/** Run once from the editor after updating, so the script may store files in Google Drive. */
/** Run once from the editor (choose it at the top → Run → Allow) so files and bills can be saved. */
function authorizeDrive() {
  const f = DriveApp.getFoldersByName(DOCS_FOLDER);
  const folder = f.hasNext() ? f.next() : DriveApp.createFolder(DOCS_FOLDER);
  Logger.log('Drive access OK. Documents folder: ' + folder.getName() + ' — now Deploy → Manage deployments → ✏️ → New version → Deploy.');
}

// ---------------------------------------------------------------------------
// Accountant's own spreadsheet: every money entry made in the app is also
// written to a Day Book tab there (Date | DR | CR | Narration | Remarks |
// App Ref). Edits update the same line, deletes remove it. Rows that came
// from the Day Book import are not written back. The script owner needs edit
// access to that spreadsheet.
// ---------------------------------------------------------------------------
const MIRROR_TABLES = ['ClientPayments', 'ClientWork', 'OfficeExpenses', 'SalaryAdvances', 'SalaryPayments', 'ExpensePayments', 'MoneyIn', 'MoneyOut'];
const MIRROR_HEAD = ['Date', 'DR', 'CR', 'Narration', 'Remarks', 'App Ref'];

// Which spreadsheet holds the Day Book: the linked one if it has the tab, else
// the office spreadsheet if it has it (so a wrong or old link never blocks the sync).
function dayBookBook_(cfg, forRead) {
  const tab = cfg.tab || 'Day Book';
  let linked = null;
  if (cfg.spreadsheetId) { try { linked = SpreadsheetApp.openById(cfg.spreadsheetId); } catch (e) { linked = null; } }
  if (linked && !forRead) return linked; // writes go to the linked file (the tab is created there)
  const lt = linked && linked.getSheetByName(tab);
  if (lt && lt.getLastRow() > 1 && !onlyAppRows_(lt)) return linked;
  const office = ss_();
  if (office.getSheetByName(tab)) return office;
  if (lt) return linked;
  if (cfg.spreadsheetId && !linked) throw err_('Cannot open the accountant\'s spreadsheet. Share it (Editor) with the Google account that owns this Apps Script, and check the link.');
  return linked || office;
}

// True when a Day Book tab holds only lines the dashboard wrote itself (no accountant lines).
function onlyAppRows_(sh) {
  const last = sh.getLastRow();
  const w = Math.max(sh.getLastColumn(), 6);
  const v = sh.getRange(1, 1, last, w).getValues();
  const refCol = v[0].map(String).indexOf('App Ref');
  if (refCol < 0) return false;
  return v.slice(1).every(function (r) { return !(r[1] || r[2]) || (r[refCol] && !/^DB-/.test(String(r[refCol]))); });
}

// Empty spreadsheetId = the Day Book is a tab of this same (office) spreadsheet.
function mirrorSheet_(cfg, noCreate) {
  const ss = dayBookBook_(cfg, true); // reads and writes use the same Day Book
  let sh = ss.getSheetByName(cfg.tab || 'Day Book');
  if (!sh) {
    if (noCreate) return { sh: null, ss: ss, name: ss.getName() };
    sh = ss.insertSheet(cfg.tab || 'Day Book');
    sh.getRange(1, 1, 1, MIRROR_HEAD.length).setValues([MIRROR_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  let refCol = head.indexOf('App Ref') + 1;
  if (!refCol) refCol = Math.max(lastCol, 5) + 1;
  // App Ref + App Sync need two columns; a sheet may have none to spare.
  if (sh.getMaxColumns() < refCol + 1) sh.insertColumnsAfter(sh.getMaxColumns(), refCol + 1 - sh.getMaxColumns());
  if (head[refCol - 1] !== 'App Ref') sh.getRange(1, refCol).setValue('App Ref').setFontWeight('bold');
  return { sh: sh, refCol: refCol, name: ss.getName(), ss: ss };
}

// Paid from / received in a director's own bank or card: said in the Day Book line.
function isCompanyAccount_(a) { return !a || /^company\b/i.test(String(a)); }
function mirrorRow_(table, r) {
  const row = mirrorRowRaw_(table, r);
  if (row && !isCompanyAccount_(r.account)) row[3] = row[3] + ' [' + (row[2] ? 'received in ' : 'paid from ') + r.account + ']';
  return row;
}
function mirrorRowRaw_(table, r) {
  const client = function (id) { const c = readTable_('Clients').filter(function (x) { return x.id === id; })[0]; return c ? c.name : ''; };
  const emp = function (id) { const e = readTable_('Employees').filter(function (x) { return x.id === id; })[0]; return e ? e.name : ''; };
  const pay = function (x) { return [x.mode, x.reference || x.billNo].filter(Boolean).join(' '); };
  switch (table) {
    case 'ClientPayments': return [r.date, '', Number(r.amount) || 0, 'Received from ' + client(r.clientId) + (pay(r) ? ' (' + pay(r) + ')' : ''), client(r.clientId)];
    case 'ClientWork': return [r.date, Number(r.amount) || 0, '', [r.costType, r.description, r.vendor].filter(String).join(' — '), client(r.clientId) + ' Site'];
    case 'OfficeExpenses': return [r.date, Number(r.amount) || 0, '', [r.description || r.category, r.paidTo].filter(String).join(' — ') + (r.mode ? ' (' + r.mode + ')' : ''), r.category];
    case 'SalaryAdvances': return [r.date, Number(r.amount) || 0, '', 'Being Payment to ' + (r.mode ? r.mode + ' ' : '') + emp(r.employeeId) + ' Advance', emp(r.employeeId) + ' Advance (' + monthName_(r.salaryMonth) + ')'];
    case 'ExpensePayments': return [r.date, Number(r.amount) || 0, '', 'Being Payment to ' + (r.mode ? r.mode + ' ' : '') + emp(r.employeeId) + ' Conveyance & Expense', emp(r.employeeId) + ' ( Conveyance & Expense ) for ' + monthName_(r.salaryMonth)];
    case 'MoneyOut': {
      // cash put into the bank: a receipt in the bank's book (contra); other transfers: paid out of the first account
      if (r.type === 'Transfer to own account / cash' && /bank/i.test(r.toAccount || '') && !/bank/i.test(r.account || '')) return [r.date, '', Number(r.amount) || 0, 'Deposited in ' + r.toAccount + ' from ' + (r.account || 'cash') + (r.reference ? ' (' + r.reference + ')' : ''), 'Contra — ' + r.type];
      const who = r.employeeId ? emp(r.employeeId) : String(r.toAccount || r.toName || ''); const how = [r.mode, r.reference].filter(Boolean).join(' '); return [r.date, Number(r.amount) || 0, '', 'Paid to ' + who + (how ? ' (' + how + ')' : ''), who + ' — ' + r.type]; }
    case 'MoneyIn': { const who = r.employeeId ? emp(r.employeeId) : String(r.fromName || ''); const how = [r.mode, r.reference].filter(Boolean).join(' '); return [r.date, '', Number(r.amount) || 0, 'Received from ' + who + (how ? ' (' + how + ')' : ''), who + ' — ' + r.type]; }
    case 'SalaryPayments': return [r.paidDate, Number(r.paidAmount) || 0, '', 'Being Payment to ' + (r.mode ? r.mode + ' ' : '') + emp(r.employeeId) + ' Salary', emp(r.employeeId) + ' Salary for ' + monthName_(r.salaryMonth)];
  }
  return null;
}

function monthName_(m) {
  const x = String(m || '').match(/^(\d{4})-(\d{2})/);
  return x ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(x[2]) - 1] + ' ' + x[1] : String(m || '');
}

// An expense typed in the dashboard goes into the employee's own expense tab
// ("<Name> Exp Sheet"), marked "App <id>" in Remarks so it is not read back twice.
const APP_MARK_ = /^App\s+[A-Z]{2}[\w-]*$/;
function expenseRowFor_(r) {
  const what = [r.expenseType, r.fromTo, r.notes].filter(function (x) { return String(x || '').trim() && !/\[/.test(x); }).join(' — ');
  return [r.date, (Number(r.km) ? 'Conveyance ' + r.km + ' km × ' + (Number(r.rate) || '') + ' — ' : '') + (what || 'Expense'), Number(r.amount) || 0, '', 'App ' + r.id];
}
function mirrorExpense_(r, op) {
  const cfg = readSettings_().mirror;
  const ss = expenseBook_();
  const emp = readTable_('Employees').filter(function (e) { return e.id === r.employeeId; })[0];
  if (!emp && op !== 'delete') return;
  let tab = emp ? expenseTabs_(ss, cfg.tab || 'Day Book').filter(function (t) { return t.emp.id === emp.id; })[0] : null;
  let sh = tab ? tab.sh : null;
  if (!sh && op === 'delete') {
    // the employee may be gone: look in every tab for the mark
    ss.getSheets().forEach(function (x) { if (!sh && !SCHEMA[x.getName()] && x.getLastRow() && x.createTextFinder('App ' + r.id).matchEntireCell(true).findNext()) sh = x; });
    if (!sh) return;
  }
  if (!sh) {
    sh = ss.insertSheet(emp.name + ' Exp Sheet');
    sh.getRange(1, 1, 2, 5).setValues([['', emp.name + ' Exp Sheet', '', '', ''], ['Date', 'Particulars', 'Dr Amount', 'Cr Amount', 'Remarks']]);
    sh.getRange(2, 1, 1, 5).setFontWeight('bold');
  }
  const hit = sh.getLastRow() ? sh.createTextFinder('App ' + r.id).matchEntireCell(true).findNext() : null;
  if (op === 'delete') { if (hit) sh.deleteRow(hit.getRow()); return; }
  const row = expenseRowFor_(r);
  const at = hit ? hit.getRow() : sh.getLastRow() + 1;
  sh.getRange(at, 1, 1, 5).setValues([row]);
}

function mirror_(table, r, op, force) {
  if (table === 'EmployeeExpenses') {
    if (op !== 'delete' && /\[(import:|daybook)/.test(r.notes || '')) return;
    try { mirrorExpense_(r, op); } catch (e) { audit_({ email: 'system' }, 'accountant sheet failed', table, r.id, String(e && e.message || e).slice(0, 200)); }
    return;
  }
  if (MIRROR_TABLES.indexOf(table) < 0) return;
  const cfg = readSettings_().mirror;
  if (op !== 'delete' && !force && /\[(import:|daybook)/.test(r.notes || '')) return;
  try {
    const m = mirrorSheet_(cfg);
    const last = m.sh.getLastRow();
    const refs = last > 1 ? m.sh.getRange(2, m.refCol, last - 1, 1).getValues().map(function (x) { return String(x[0]); }) : [];
    const at = refs.indexOf(r.id);
    if (op === 'delete') {
      if (at >= 0) m.sh.deleteRow(at + 2);
      return;
    }
    const row = mirrorRow_(table, r);
    if (!row) return;
    let target = at >= 0 ? at + 2 : last + 1;
    const day = String(row[0] || '').slice(0, 10);
    if (at >= 0 && last > 1 && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
      // the date was changed: the line moves to its new place in the book
      const d = dayOf_(m.sh.getRange(target, 1).getValue());
      if (d && d !== day) { m.sh.deleteRow(target); target = -1; }
    }
    if (target < 0 || (at < 0 && last > 1 && /^\d{4}-\d{2}-\d{2}$/.test(day))) {
      // a new line goes in date order: after the last line of that day or earlier (an April entry typed in December lands in April)
      const n = m.sh.getLastRow();
      const dates = n > 1 ? m.sh.getRange(2, 1, n - 1, 1).getValues().map(function (x) { return dayOf_(x[0]); }) : [];
      let after = dates.length;
      while (after > 0 && (!dates[after - 1] || dates[after - 1] > day)) after--;
      if (after === dates.length) target = n + 1;
      else { m.sh.insertRowsAfter(after + 1, 1); target = after + 2; }
    }
    m.sh.getRange(target, 1, 1, 5).setValues([row]);
    m.sh.getRange(target, m.refCol).setValue(r.id);
  } catch (e) {
    audit_({ email: 'system' }, 'accountant sheet failed', table, r.id, String(e && e.message || e).slice(0, 200));
  }
}

// yyyy-MM-dd of a Day Book date cell (a date, or text such as 05-11-2026 / 2026-11-05); '' if none
function dayOf_(x) {
  if (x instanceof Date && !isNaN(x)) return Utilities.formatDate(x, TZ, 'yyyy-MM-dd');
  const t = String(x || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const m = t.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/);
  if (!m) return '';
  const a = Number(m[1]), b = Number(m[2]);
  const dd = b > 12 ? b : a, mm = b > 12 ? a : b; // 10-24-2026 is month-day
  return m[3] + '-' + ('0' + mm).slice(-2) + '-' + ('0' + dd).slice(-2);
}

function mirrorBackfill_() {
  const cfg = readSettings_().mirror;
  const m = mirrorSheet_(cfg);
  const last = m.sh.getLastRow();
  const have = {};
  if (last > 1) m.sh.getRange(2, m.refCol, last - 1, 1).getValues().forEach(function (x) { have[String(x[0])] = true; });
  const out = [];
  MIRROR_TABLES.forEach(function (t) {
    readTable_(t).forEach(function (r) {
      if (have[r.id] || /\[(import:|daybook)/.test(r.notes || '')) return;
      const row = mirrorRow_(t, r);
      if (row && row[0] && (Number(row[1]) || Number(row[2]))) out.push({ row: row, id: r.id });
    });
  });
  if (out.length) {
    const width = m.refCol;
    m.sh.getRange(last + 1, 1, out.length, width).setValues(out.map(function (o) { const a = o.row.slice(); while (a.length < width) a.push(''); a[width - 1] = o.id; return a; }));
  }
  // employee expenses typed in the dashboard → their tabs
  let ex = 0;
  const marks = {};
  expenseBook_().getSheets().forEach(function (x) {
    if (SCHEMA[x.getName()] || !x.getLastRow()) return;
    x.createTextFinder('^App [A-Z]{2}[\\w-]*$').useRegularExpression(true).findAll().forEach(function (c) { marks[String(c.getValue()).slice(4)] = true; });
  });
  readTable_('EmployeeExpenses').forEach(function (r) {
    if (marks[r.id] || /\[(import:|daybook)/.test(r.notes || '')) return;
    mirrorExpense_(r, 'upsert'); ex++;
  });
  return out.length + ex;
}

function mirrorSyncAll_(user) {
  needRole_(user, WRITE_ROLES);
  const cfg = readSettings_().mirror;
  let n = 0;
  MIRROR_TABLES.concat(['EmployeeExpenses']).forEach(function (t) {
    readTable_(t).forEach(function (r) { if (!/\[(import:|daybook)/.test(r.notes || '')) { mirror_(t, r, 'upsert'); n++; } });
  });
  audit_(user, 'sync', 'Accountant sheet', '', n + ' entries');
  return { synced: n };
}

// ---------------------------------------------------------------------------
// Day Book → dashboard. Lines the accountant writes in the Day Book tab are
// read every 15 minutes (or on "Sync now"), sorted by the rules below into
// client payments, site costs, office expenses, advances and salary, and
// linked back through the App Ref column (DB-…). Edited lines are re-sorted,
// deleted lines are removed from the dashboard. Lines written by the
// dashboard itself (App Ref = a record id) are skipped.
// ---------------------------------------------------------------------------
const DAYBOOK_TAG = '[daybook]';
let SALARY_INFO_ = {};
let SALARY_MONTHS_ = {};
let TAB_ADVANCES_ = {};
let TAB_SKIPPED_ = {}; // expense-tab rows that were not counted, per employee, with the reason
let PERSON_LEDGER_ = {}; // directors / VPs: money given to, paid for, and taken from the company

// People who put money into the company or pay for it (CEO / COO / Director / VP …): their account with the company,
// from the Day Book (and their own expense tab). gave = money given to the company; paid = paid for the company from
// their own account / card / pocket; salary = salary earned (Salary Sheet months);
// took = money the company paid them (imprest, drawings, salary, repayment).
const LEDGER_TITLES_ = /\b(ceo|coo|cfo|cto|md|director|founder|co-?founder|partner|owner|proprietor|vp|vice president)\b/i;
function personLedger_(lines, expenseLines) {
  const out = {};
  const phones = {};
  readTable_('Users').forEach(function (u) { const d = String(u.phone || '').replace(/\D/g, '').slice(-10); if (d.length === 10) phones[String(u.name).toLowerCase()] = d; });
  runEmployees_().filter(function (e) { return LEDGER_TITLES_.test(e.designation || '') && e.status !== 'Inactive'; }).forEach(function (e) {
    const first = String(e.name).trim().split(/\s+/)[0].toLowerCase();
    if (first.length < 3) return;
    const pat = first.replace(/[.*+?^${}()|[\]\\]/g, '').replace(/oo|u/g, '(?:oo|u)');
    const nums = [String(e.phone || '').replace(/\D/g, '').slice(-10), phones[String(e.name).toLowerCase()] || ''].filter(function (d) { return d.length === 10; });
    const re = new RegExp('\\b' + pat + '\\b' + (nums.length ? '|' + nums.join('|') : ''), 'i');
    const list = [];
    lines.forEach(function (l) {
      if (l.ref && !/^DB-/.test(String(l.ref))) return; // typed in the dashboard: the dashboard adds those itself
      const nar = String(l.narration || ''), rem = String(l.remarks || '');
      const inNar = re.test(nar), inRem = re.test(rem);
      if (!inNar && !inRem) return;
      const amount = Number(l.cr) || Number(l.dr) || 0;
      if (!amount || !l.date) return;
      let kind;
      if (Number(l.cr) > 0) kind = 'gave';
      else if (inNar && !/payment from credit card/i.test(nar)) kind = 'took';
      else kind = 'paid';
      list.push({ date: l.date, kind: kind, amount: amount, text: (nar + (rem ? ' | ' + rem : '')).slice(0, 160), ref: l.ref || '' });
    });
    // salary earned, for the months the accountant's Salary Sheet has (paid ones show above as "took")
    const key = first.replace(/oo/g, 'u');
    Object.keys(SALARY_MONTHS_ || {}).forEach(function (m) {
      const sheet = SALARY_MONTHS_[m] || {};
      const k = Object.keys(sheet).filter(function (x) { return x.replace(/oo/g, 'u') === key; })[0];
      if (!k) return;
      const row = sheet[k];
      const earned = (Number(row.pay) || 0) + (Number(row.advance) || 0) || Number(row.salary) || 0;
      if (!earned) return;
      const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
      const due = (mo === 12 ? (y + 1) + '-01' : y + '-' + ('0' + (mo + 1)).slice(-2)) + '-10';
      list.push({ date: due, kind: 'salary', amount: earned, text: 'Salary for ' + monthName_(m) + ' (Salary Sheet)', ref: '' });
    });
    (expenseLines || []).filter(function (x) { return x.employeeId === e.id; }).forEach(function (x) {
      list.push({ date: x.date, kind: 'paid', amount: x.amount, text: (x.desc || 'Expense') + ' (own pocket · "' + x.tab + '" tab)', ref: x.key || '' });
    });
    if (list.length) out[e.id] = list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  });
  return out;
}
let DAYBOOK_LINES_ = []; // advances written in each employee's own tab: { 'yyyy-MM': { employeeId: amount } }
let SYNC_BUDGET_MS_ = 240000; // ~4 of the 6 minutes Google allows per run

function cleanRule_(r) {
  const actions = ['ignore', 'client', 'site', 'office', 'staff', 'advance', 'salary'];
  return {
    match: String(r.match || '').toLowerCase().slice(0, 300), unless: String(r.unless || '').toLowerCase().slice(0, 300),
    field: ['both', 'narration', 'remarks'].indexOf(r.field) >= 0 ? r.field : 'both', dir: ['any', 'in', 'out'].indexOf(r.dir) >= 0 ? r.dir : 'any',
    action: actions.indexOf(r.action) >= 0 ? r.action : 'ignore', target: String(r.target || '').slice(0, 120), costType: String(r.costType || '').slice(0, 30),
    fallback: r.fallback === 'salary' ? 'salary' : 'advance', note: String(r.note || '').slice(0, 120),
  };
}

function defaultDayBookRules_() {
  const R = function (dir, field, match, action, target, extra) { return Object.assign({ dir: dir, field: field, match: match, action: action, target: target || '', unless: '', costType: '', fallback: 'advance', note: '' }, extra || {}); };
  return [
    R('in', 'both', 'digvijay', 'ignore', '', { note: 'Capital from Digvijay ji' }),
    R('in', 'both', 'abhishek, askabhi, personal, capital, 9667999139', 'ignore', '', { note: 'Capital from Abhishek ji' }),
    R('in', 'both', 'vibhoot', 'ignore', '', { note: 'Money from Vibhooti ji' }),
    R('any', 'both', 'cash received from bank, cash deposit, transfer to idfc, cnrb bank', 'ignore', '', { note: 'Transfer between own accounts' }),
    R('out', 'narration', 'abhishek', 'ignore', '', { note: 'Drawings by Abhishek ji' }),
    R('out', 'remarks', 'capital', 'ignore', '', { note: 'Drawings by Abhishek ji' }),
    R('out', 'both', 'vibhuti, vibhooti', 'ignore', '', { unless: 'material', note: 'Paid to Vibhooti ji (imprest)' }),
    R('out', 'both', 'aunty, cleaning staff', 'salary', 'Office Cleaning Aunty'),
    R('out', 'both', 'bank charge, mobile alert', 'office', 'Bank Charges'),
    R('out', 'both', 'rent', 'office', 'Office Rent', { unless: 'rental, current, parent, different' }),
    R('out', 'both', 'light payment, electricity', 'office', 'Electricity Bill'),
    R('out', 'both', 'ac purchased, system purchased, chair, water dispenser, attendance device, headphone, wall clock, laser measure, tally purchased', 'office', 'Office Equipment & Assets'),
    R('out', 'both', 'software, caller desk, graphy, eloquent', 'office', 'Software & Subscriptions'),
    R('out', 'both', 'facebook, advertis, marketing, mannan, office cards', 'office', 'Advertisement & Marketing'),
    R('out', 'both', 'legal, itr, navendu, niranjan, msk associates, tax payment', 'office', 'Legal & Professional'),
    R('out', 'both', 'internet, wifi, telephone, credit card vi', 'office', 'Internet / Phone'),
    R('out', 'both', 'porter boy, courier, parcel', 'office', 'Postage & Courier'),
    R('out', 'both', 'printing, stationary, stationery', 'office', 'Stationery'),
    R('out', 'both', 'entertainment, burger', 'office', 'Staff Welfare & Entertainment'),
    R('out', 'both', 'office exp, office expense, hari om, cctv, paid to lata', 'office', 'General Office Expense'),
    R('out', 'remarks', 'suspense', 'office', 'Suspense (to classify)', { unless: 'farman, sabir, ruplal, kundan, sakib, ishaq, jindal, s.d, sd trading, laser, deepak, false ceiling, kkbk, salary' }),
    R('any', 'both', 'shri krishna, mohit garg', 'client', 'Shri Krishna Enterprises (Mohit Garg)'),
    R('any', 'both', 'mridul, dwarka, ace divino, tile la', 'client', 'Mridul Sharma (Dwarka Sec 23)'),
    R('any', 'both', 'mohit, plumber, 7210257902, adv moh', 'client', 'Mohit Sharma (Mohit Ji Site)'),
    R('any', 'both', 'abhijeet', 'client', 'Abhijeet Ji'),
    R('any', 'both', 'sushil, teriwal, tekriwal', 'client', 'Sushil Tekriwal'),
    R('any', 'both', 'rakesh', 'client', 'Rakesh (Mayur Vihar Ph-3)'),
    R('any', 'both', 'ravind', 'client', 'Ravindra Aggarwal'),
    R('any', 'both', 'soubh, saubh', 'client', 'Soubhagya Sahoo'),
    R('any', 'both', 'nirvesh, narvesh', 'client', 'Nirvesh Gupta'),
    R('any', 'both', 'kuldeep', 'client', 'Kuldeep Keshari (Noida)'),
    R('any', 'both', 'sumit ji site', 'client', 'Sumit Ji Site'),
    R('any', 'both', 'ramawati', 'client', 'Ramawati Prasad'),
    R('any', 'both', 'preeti', 'client', 'Preeti Kumari'),
    R('any', 'both', 'aashish', 'client', 'Aashish Kumar Pathak'),
    R('any', 'both', 'niraj', 'client', 'Mridul Sharma (Dwarka Sec 23)'),
    R('out', 'both', 'afjal, afzal', 'staff', 'Afzal Ansari', { fallback: 'advance' }),
    R('out', 'both', 'saban, sawan', 'staff', 'Saban Jha', { fallback: 'salary' }),
    R('out', 'both', 'ayush, aayush', 'staff', 'Ayush Kumar', { fallback: 'advance', unless: 'paint' }),
    R('out', 'both', 'archit', 'staff', 'Archit Kumar', { fallback: 'salary' }),
    R('out', 'both', 'karun', 'staff', 'Karun Kumar', { fallback: 'salary' }),
    R('out', 'both', 'divya, kkbk0005289', 'staff', 'Divya Singh', { fallback: 'salary' }),
    R('out', 'both', 'prem jha', 'staff', 'Prem Jha', { fallback: 'salary' }),
    R('out', 'both', 'lata', 'staff', 'Lata Rawat', { fallback: 'salary' }),
    R('out', 'both', 'nehal', 'staff', 'Nehal', { fallback: 'salary' }),
    R('out', 'both', 'ghanshyam', 'staff', 'Ghanshyam Jha', { fallback: 'salary' }),
    R('in', 'both', 'suspense', 'ignore', '', { note: 'Receipt not linked to a client' }),
  ];
}

function dayBookRules_() {
  return readSettings_().dayBookRules || defaultDayBookRules_();
}

function linkSummary_(c) {
  return (c.kind + ' ' + (c.client || c.employee || c.category || c.why || '') + (c.costType ? ' ' + c.costType : '') + (c.salaryMonth ? ' ' + c.salaryMonth : '') + (c.officeCategory ? ' office:' + c.officeCategory : '') +
    (c.parts ? ' split:' + c.parts.map(function (p) { return p.kind[0] + p.amount + (p.employee || '').slice(0, 6); }).join('/') : '')).slice(0, 200);
}

function costTypeOf_(t, narr) {
  if (/transport|porter of|md zebrel|loower|driver/.test(t)) return 'Transport';
  if (/material/.test(narr)) return 'Material';
  if (/painter|labou?r|contractor|civil|carp|plumb|epoxy|expoy|grouting|labor|piping|paiping/.test(t)) return 'Labour';
  if (/material|timber|wood|wodden|trading|paint|ply|stone|hardware|frames|snik|sink|gm ind|g mind|bricks|sehrawat|daksh|balaji|jindal|kaila|hlmk|sofa|nfc|tiles|channel/.test(t)) return 'Material';
  if (/farman|sabir|shabir|sonu|niraj|sakib|nasim|sanjeet|shoaib|ishaq|ruplal|rupal|ugan|kundan|dharmendra|fateh|prateek|deepak|simran|amit|mukhtar|asif/.test(t)) return 'Labour';
  return 'Other';
}

// Salary month starts on the 10th (Settings → Company → cycle day, default 10).
// "October" = 10 Oct – 9 Nov: expenses and advances in those dates count in
// October's salary, which is paid after that.
function cycleDay_() { return Math.min(28, Math.max(0, Number(readSettings_().company.cycleDay))) || 0; }
function cycleOf_(date) {
  const d = new Date(String(date).slice(0, 10) + 'T00:00:00');
  if (isNaN(d)) return String(date).slice(0, 7);
  if (d.getDate() < cycleDay_()) d.setDate(0); // before the 10th = the month before
  return Utilities.formatDate(d, TZ, 'yyyy-MM');
}
// Which salary month a payment to an employee is for:
//  - the text names a month ("conveyance for nov", "October salary") → that month
//  - conveyance / travel / fuel is paid in the month it is for → the month of the date
//  - otherwise salary is paid after the month ends → the month whose cycle ended last
const MONTH_WORDS_ = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function paidForMonth_(date, text, split) {
  const t = String(text || '').toLowerCase();
  const m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/);
  if (m && !/\d{1,2}[-\/ ](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(t)) {
    const mi = MONTH_WORDS_.indexOf(m[1].slice(0, 3)) + 1;
    let y = Number(String(date).slice(0, 4));
    const dm = Number(String(date).slice(5, 7));
    if (mi > dm + 1) y--; // "dec" paid in January = last year's December
    return y + '-' + ('0' + mi).slice(-2);
  }
  // "salary adv" = an advance on this month's salary (10th–9th month of the date)
  if (!split && /\badv/.test(t) && !/convey|convay|conve\b|expense|\bexp\b|petrol|fuel|travel|travai/.test(t)) return cycleOf_(date);
  // Salary, conveyance and expenses are paid the month after: October's in November, November's in December.
  return workMonthOf_(date);
}

// A salary payment is for the month whose cycle ended last (paid on 12 Oct →
// September; "salary advance" on 5 Nov, near the end of October's cycle → October).
function workMonthOf_(date) {
  const y = Number(String(date).slice(0, 4)), m = Number(String(date).slice(5, 7));
  return m === 1 ? (y - 1) + '-12' : y + '-' + ('0' + (m - 1)).slice(-2);
}

function salaryMonthOf_(date, cutoff) {
  const d = new Date(date + 'T00:00:00');
  if (d.getDate() <= cutoff) d.setDate(0);
  return Utilities.formatDate(d, TZ, 'yyyy-MM');
}

// Decide what one Day Book line is. Returns { kind, ... } without saving.
// A person's monthly salary: latest Salary Sheet block that has them, else their employee record.
function knownSalary_(name) {
  const key = String(name).trim().split(/\s+/)[0].toLowerCase();
  if ((SALARY_INFO_ || {})[key]) return Number(SALARY_INFO_[key].salary) || 0;
  const months = Object.keys(SALARY_MONTHS_ || {}).sort().reverse();
  for (let i = 0; i < months.length; i++) if (SALARY_MONTHS_[months[i]][key]) return Number(SALARY_MONTHS_[months[i]][key].salary) || 0;
  const e = (RUN_ ? runEmployees_() : []).filter(function (x) { return String(x.name).trim().toLowerCase() === String(name).trim().toLowerCase(); })[0];
  return e ? Number(e.monthlySalary) || 0 : 0;
}

// A payment to an employee that says conveyance / expense (and not salary) pays their expenses.
function classifyLine_(line, rules) {
  const c = classifyLineRaw_(line, rules);
  if (c && c.kind === 'salary' && !c.parts) {
    const t = (String(line.narration || '') + ' | ' + String(line.remarks || '')).toLowerCase();
    if (/convey|convay|conve\b|expense|\bexp\b|petrol|fuel|travel|travai/.test(t) && !/\bsal(ary)?\b/.test(t)) c.kind = 'exppay';
  }
  // The bank's own note says "salary" and the line names a staff member, but a payee rule sent it to a
  // site / office (e.g. the driver's UPI learned from a site trip): it is that person's salary.
  if (c && (c.kind === 'site' || c.kind === 'office') && line.dr && !c.parts) {
    const t = (String(line.narration || '') + ' | ' + String(line.remarks || '')).toLowerCase();
    if (/\bsalary\b/.test(t) && !/imprest|labou?r\s*sal|site\s*sal/.test(t)) {
      const emp = staffNamedIn_(t);
      if (emp) {
        c.kind = 'salary'; c.employee = emp.name; c.salaryMonth = paidForMonth_(line.date, t);
        delete c.client; delete c.costType; delete c.category;
      }
    }
  }
  return c;
}
// The one staff member (not a director / VP) whose first name is in the text; none or several = null.
function staffNamedIn_(text) {
  const alias = { afjal: 'afzal' };
  const words = String(text || '').toLowerCase().replace(/oo/g, 'u').split(/[^a-z]+/).map(function (w) { return alias[w] || w; });
  const hits = runEmployees_().filter(function (e) {
    if (LEDGER_TITLES_.test(e.designation || '') || e.status === 'Inactive') return false;
    const f = firstName_(e.name).replace(/oo/g, 'u');
    return f.length >= 4 && !/^(office|rent|electricity|water|total|cleaning|staff)$/.test(f) && words.indexOf(f) >= 0;
  });
  return hits.length === 1 ? hits[0] : null;
}
function classifyLineRaw_(line, rules) {
  const narr = line.narration.toLowerCase();
  const rem = line.remarks.toLowerCase();
  const both = narr + ' | ' + rem;
  const dir = line.cr ? 'in' : 'out';
  const amount = line.cr || line.dr;
  const has = function (text, list) { return list.split(',').map(function (x) { return x.trim(); }).filter(String).some(function (k) { return text.indexOf(k) >= 0; }); };
  const rule = rules.filter(function (r) {
    if (r.dir !== 'any' && r.dir !== dir) return false;
    const text = r.field === 'narration' ? narr : r.field === 'remarks' ? rem : both;
    return r.match && has(text, r.match) && !(r.unless && has(both, r.unless));
  })[0];
  const desc = line.narration.toLowerCase() === line.remarks.toLowerCase() || !line.remarks ? line.narration : line.narration + ' — ' + line.remarks;
  const mode = /credit card/.test(both) ? 'Card' : /\bupi\b|@/.test(both) ? 'UPI' : /neft|rtgs|imps|bank/.test(both) ? 'Bank Transfer' : /cash/.test(both) ? 'Cash' : '';
  const base = { amount: amount, date: line.date, desc: desc, mode: mode };
  if (rule && rule.action === 'ignore') return Object.assign(base, { kind: 'ignore', why: rule.note || 'Ignored by rule' });
  if (rule && rule.action === 'office') return Object.assign(base, { kind: dir === 'in' ? 'ignore' : 'office', category: rule.target || 'General Office Expense', why: 'Office expense' });
  if (rule && rule.action === 'client') {
    if (dir === 'in') return Object.assign(base, { kind: 'payment', client: rule.target });
    return Object.assign(base, { kind: 'site', client: rule.target, costType: rule.costType || costTypeOf_(both, narr) });
  }
  if (rule && (rule.action === 'staff' || rule.action === 'advance' || rule.action === 'salary')) {
    if (dir === 'in') return Object.assign(base, { kind: 'ignore', why: 'Money in from an employee' });
    let k = rule.action === 'staff' ? null : rule.action;
    if (!k) k = /salary\s*adv|adv(ance)?\.?\s*salary/.test(both) ? 'salary' : /advance|adv\b|imprest/.test(both) ? 'advance' : /salary|salry|full and final|conveyance|kkbk/.test(both) ? 'salary' : rule.fallback;
    const monthFor = function (kind, split) { return kind === 'advance' ? cycleOf_(line.date) : paidForMonth_(line.date, both, split); };
    const out = Object.assign(base, { kind: k, employee: rule.target, salaryMonth: monthFor(k) });
    const num = function (x) { return Number(String(x).replace(/,/g, '')) || 0; };
    // "Saban Jha ( Salary - 500, Advance - 1000 )": one payment, two parts
    const sm = both.match(/salary\s*[-:=]?\s*(?:rs\.?|₹)?\s*(\d[\d,]*)/), am = both.match(/adv(?:ance)?\s*[-:=]?\s*(?:rs\.?|₹)?\s*(\d[\d,]*)/);
    if (sm && am && num(sm[1]) > 0 && num(am[1]) > 0 && Math.abs(num(sm[1]) + num(am[1]) - amount) < 1) {
      out.parts = [
        { kind: 'salary', employee: rule.target, amount: num(sm[1]), salaryMonth: monthFor('salary', true) },
        { kind: 'advance', employee: rule.target, amount: num(am[1]), salaryMonth: monthFor('advance') },
      ];
      return out;
    }
    // "Prem Jha & Cleaner Aunty Salary Adv": one payment for two people. The
    // others get their salary from the Salary Sheet; the first named gets the rest.
    if (k === 'salary') {
      const people = [];
      rules.forEach(function (r) {
        if (['staff', 'salary', 'advance'].indexOf(r.action) < 0 || !r.target || (r.dir !== 'any' && r.dir !== dir)) return;
        const text = r.field === 'narration' ? narr : r.field === 'remarks' ? rem : both;
        if (!r.match || !has(text, r.match) || (r.unless && has(both, r.unless))) return;
        if (people.some(function (x) { return x.target === r.target; })) return;
        const pos = Math.min.apply(null, r.match.split(',').map(function (w) { const i = both.indexOf(w.trim()); return i < 0 ? 1e9 : i; }));
        people.push({ target: r.target, pos: pos });
      });
      if (people.length > 1) {
        people.sort(function (a, b) { return a.pos - b.pos; });
        let left = amount;
        const parts = [];
        people.slice(1).forEach(function (pp) {
          const sal = knownSalary_(pp.target);
          if (sal > 0 && sal < left) { parts.push({ kind: 'salary', employee: pp.target, amount: sal, salaryMonth: monthFor('salary', true) }); left -= sal; }
        });
        if (parts.length) {
          out.parts = [{ kind: 'salary', employee: people[0].target, amount: left, salaryMonth: monthFor('salary', true) }].concat(parts);
          out.employee = people[0].target;
        }
      }
    }
    return out;
  }
  if (rule && rule.action === 'site') return Object.assign(base, { kind: dir === 'in' ? 'ignore' : 'site', client: rule.target || 'Unassigned site work', costType: rule.costType || costTypeOf_(both, narr) });
  if (dir === 'in') return Object.assign(base, { kind: 'ignore', why: 'Receipt with no matching client rule' });
  return Object.assign(base, { kind: 'site', client: 'Unassigned site work', costType: costTypeOf_(both, narr) });
}

function readDayBookLines_(m) {
  const last = m.sh.getLastRow();
  if (last < 2) return [];
  const width = Math.max(m.refCol + 1, 7);
  const vals = m.sh.getRange(2, 1, last - 1, width).getValues();
  const disp = m.sh.getRange(2, 1, last - 1, 1).getDisplayValues();
  const out = [];
  let lastDate = '';
  vals.forEach(function (r, i) {
    const dr = Number(String(r[1]).replace(/[₹,\s]/g, '')) || 0;
    const cr = Number(String(r[2]).replace(/[₹,\s]/g, '')) || 0;
    let date = r[0] instanceof Date ? fixSwapped_(Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd'), lastDate) : '';
    if (!date && disp[i][0]) {
      const dm = String(disp[i][0]).match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/);
      if (dm) date = dm[3] + '-' + ('0' + dm[2]).slice(-2) + '-' + ('0' + dm[1]).slice(-2);
    }
    if (date) lastDate = date; else date = lastDate;
    if ((!dr && !cr) || !date) return;
    out.push({
      row: i + 2, date: date, dr: dr, cr: cr, narration: String(r[3] || '').trim(), remarks: String(r[4] || '').trim(),
      ref: String(r[m.refCol - 1] || '').trim(), hash: String(r[m.refCol] || '').trim(),
    });
  });
  return out;
}

function lineHash_(l) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, [l.date, l.dr, l.cr, l.narration, l.remarks].join('|'), Utilities.Charset.UTF_8)).slice(0, 16);
}

function previewDayBook_() {
  const cfg = readSettings_().mirror;
  const m = mirrorSheet_(cfg, true);
  if (!m.sh) throw err_('No "' + cfg.tab + '" tab found in the spreadsheet');
  const rules = dayBookRules_();
  return readDayBookLines_(m).filter(function (l) { return !l.ref || /^DB-/.test(l.ref); }).slice(-300).map(function (l) {
    const c = classifyLine_(l, rules);
    return { row: l.row, date: l.date, dr: l.dr, cr: l.cr, narration: l.narration, remarks: l.remarks, kind: c.kind, target: c.client || c.employee || c.category || c.why || '', costType: c.costType || '' };
  });
}

// Run-scoped buffers so a full sync makes a handful of sheet calls instead of
// thousands (Apps Script stops a run after 6 minutes).
let RUN_ = null;
function startRun_() {
  const sal = {};
  readTable_('SalaryPayments').forEach(function (p) { sal[p.id] = p; });
  RUN_ = { adds: {}, dels: {}, sal: sal, salDirty: {}, salNew: {}, salDel: {}, named: {}, emps: null, cats: readSettings_().lists.officeCategories.slice(), catsChanged: false };
}
function runAdd_(table, o) { (RUN_.adds[table] = RUN_.adds[table] || []).push(o); }
function runDel_(table, id) { (RUN_.dels[table] = RUN_.dels[table] || {})[id] = true; }

function flushRun_(user) {
  const run = RUN_;
  Object.keys(run.salDel).forEach(function (id) { if (!run.salNew[id]) runDel_('SalaryPayments', id); });
  Object.keys(run.dels).forEach(function (t) { removeIdsRaw_(t, Object.keys(run.dels[t])); });
  Object.keys(run.salDirty).forEach(function (id) {
    if (run.salDel[id] || run.salNew[id]) return;
    const p = run.sal[id];
    patchRow_('SalaryPayments', id, { paidAmount: p.paidAmount, netPayable: p.netPayable, paidDate: p.paidDate, updatedBy: user.email, updatedAt: new Date().toISOString() });
  });
  Object.keys(run.salNew).forEach(function (id) { if (!run.salDel[id]) runAdd_('SalaryPayments', run.sal[id]); });
  Object.keys(run.adds).forEach(function (t) { appendMany_(t, run.adds[t]); });
  RUN_ = null;
  if (run.catsChanged) writeSettings_(user, [['list.officeCategories', run.cats]]);
}

function appendMany_(table, objs) {
  if (!objs.length) return;
  const sh = sheet_(table);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const types = types_(table);
  const start = sh.getLastRow() + 1;
  if (start + objs.length - 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), objs.length + 50);
  const formats = headers.map(function (k) { return types[k] ? numberFormat_(types[k]) : 'General'; });
  sh.getRange(start, 1, objs.length, headers.length)
    .setNumberFormats(objs.map(function () { return formats; }))
    .setValues(objs.map(function (o) { return headers.map(function (k) { return toCell_(o[k], types[k]); }); }));
}

// Undo what a link did in the dashboard.
function revertLink_(user, link) {
  if (!link.recordId) return;
  if (link.recordTable === 'MULTI') {
    let parts = [];
    try { parts = JSON.parse(link.recordId); } catch (e) { parts = []; }
    parts.forEach(function (p) { revertLink_(user, { recordTable: p.t, recordId: p.id, amount: p.a }); });
    return;
  }
  if (link.recordTable === 'SalaryPayments') {
    const p = RUN_ ? RUN_.sal[link.recordId] : readTable_('SalaryPayments').filter(function (x) { return x.id === link.recordId; })[0];
    if (!p) return;
    const left = Math.round((Number(p.paidAmount) - Number(link.amount)) * 100) / 100;
    if (RUN_) {
      p.paidAmount = Math.max(0, left); p.netPayable = Math.max(0, left);
      if (left <= 0 && /\[daybook\]/.test(p.notes || '')) RUN_.salDel[p.id] = true; else RUN_.salDirty[p.id] = true;
      return;
    }
    if (left <= 0 && /\[daybook\]/.test(p.notes || '')) removeIdsRaw_('SalaryPayments', [p.id]);
    else patchRow_('SalaryPayments', p.id, { paidAmount: Math.max(0, left), netPayable: Math.max(0, left) });
    return;
  }
  if (RUN_) runDel_(link.recordTable, link.recordId);
  else removeIdsRaw_(link.recordTable, [link.recordId]);
}

// Remove rows by id with one read and one write.
function removeIdsRaw_(table, ids) {
  if (!ids.length) return;
  const sh = sheet_(table);
  const values = sh.getDataRange().getValues();
  const idCol = values[0].map(String).indexOf('id');
  const drop = {};
  ids.forEach(function (id) { drop[String(id)] = true; });
  const keep = values.slice(1).filter(function (r) { return !drop[String(r[idCol])]; });
  if (keep.length === values.length - 1) return;
  if (values.length - 1 - keep.length <= 3) {
    for (let i = values.length - 1; i >= 1; i--) if (drop[String(values[i][idCol])]) sh.deleteRow(i + 1);
    return;
  }
  sh.getRange(2, 1, values.length - 1, values[0].length).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, values[0].length).setValues(keep);
}

// Latest salary block of the accountant's "Salary Sheet" tab: first name → details.
function readSalarySheet_(ss) {
  const sh = ss.getSheetByName('Salary Sheet');
  if (!sh || sh.getLastRow() < 2) return {};
  const v = sh.getRange(1, 1, sh.getLastRow(), Math.min(Math.max(sh.getLastColumn(), 1), 15)).getValues();
  let out = {};
  for (let i = 0; i < v.length; i++) {
    const head = v[i].map(function (x) { return String(x).trim().toLowerCase(); });
    const nameCol = head.indexOf('name');
    const salCol = head.indexOf('total salary');
    if (nameCol < 0 || salCol < 0) continue;
    const desCol = head.indexOf('designation');
    const joinCol = head.findIndex ? head.findIndex(function (h) { return /joining/.test(h); }) : -1;
    const absCol = head.indexOf('absent');
    const advCol = head.findIndex(function (h) { return /advance/.test(h); });
    const payCol = head.findIndex(function (h) { return /amount pay|net pay|payable/.test(h); });
    const paidCol = head.findIndex(function (h) { return /salary paid|paid early/.test(h); });
    const holCol = head.findIndex(function (h) { return /holiday/.test(h); });
    const reasonCol = head.findIndex(function (h) { return /reason|remark/.test(h); });
    // "Salary sheet for the month of October 2026" just above the header.
    let month = '';
    for (let k = i; k >= Math.max(0, i - 3) && !month; k--) {
      v[k].forEach(function (x) {
        const mm = String(x).toLowerCase().match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*[-,']?\s*(\d{4}|\d{2})\b/);
        if (mm && !month) month = (mm[2].length === 2 ? '20' + mm[2] : mm[2]) + '-' + ('0' + (['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(mm[1]) + 1)).slice(-2);
      });
    }
    const block = {};
    for (let j = i + 1; j < v.length; j++) {
      const name = String(v[j][nameCol] || '').trim();
      if (String(v[j][nameCol]).toLowerCase() === 'name') break;
      const sal = Number(v[j][salCol]) || 0;
      if (!name || !sal || /water|rent|total|electric|maint/i.test(name)) continue;
      block[name.split(/\s+/)[0].toLowerCase()] = {
        name: name, salary: sal, designation: desCol >= 0 ? String(v[j][desCol] || '').trim() : '',
        joiningDate: joinCol >= 0 && v[j][joinCol] instanceof Date ? Utilities.formatDate(v[j][joinCol], TZ, 'yyyy-MM-dd') : '',
        absent: absCol >= 0 ? Number(v[j][absCol]) || 0 : 0,
        holiday: holCol >= 0 ? Number(v[j][holCol]) || 0 : 0,
        advance: advCol >= 0 ? Number(v[j][advCol]) || 0 : 0,
        pay: payCol >= 0 && typeof v[j][payCol] === 'number' ? v[j][payCol] : null, // "T.B.D" = not decided
        paidEarly: paidCol >= 0 ? Number(v[j][paidCol]) || 0 : 0,
        reason: reasonCol >= 0 ? String(v[j][reasonCol] || '').trim().slice(0, 200) : '',
      };
    }
    if (month && Object.keys(block).length) {
      const prev = SALARY_MONTHS_[month];
      if (prev && paidCol >= 0) {
        // payment-status block: keep the attendance block, add what was paid early
        Object.keys(block).forEach(function (k) { if (prev[k]) prev[k].paidEarly = block[k].paidEarly; else prev[k] = block[k]; });
      } else SALARY_MONTHS_[month] = block;
    }
    if (Object.keys(block).length) out = block; // keep the last (latest month) block
  }
  return out;
}

// "Details of Employees" tab: blocks of  name / header row (… Mobile No.) / values.
// Only the mobile number is taken (to recognise UPI payments like 9625446517@ybl);
// bank, Aadhaar and PAN details are never copied.
function readEmployeeMobiles_(ss) {
  const sh = ss.getSheetByName('Details of Employees');
  if (!sh || sh.getLastRow() < 3) return {};
  const v = sh.getRange(1, 1, Math.min(sh.getLastRow(), 400), Math.min(Math.max(sh.getLastColumn(), 1), 12)).getValues();
  const out = {};
  for (let i = 1; i + 1 < v.length; i++) {
    const head = v[i].map(function (x) { return String(x).trim().toLowerCase(); });
    const mc = head.findIndex(function (h) { return /mobile|phone|contact/.test(h); });
    if (mc < 0) continue;
    const name = v[i - 1].map(String).filter(function (x) { return /[a-z]/i.test(x) && !/^\d/.test(x); })[0];
    const d = String(v[i + 1][mc] || '').replace(/\D/g, '').slice(-10);
    if (name && d.length === 10) out[firstName_(name)] = d;
  }
  return out;
}
function applyEmployeeMobiles_(user, mobiles) {
  let n = 0;
  if (!Object.keys(mobiles).length) return 0;
  readTable_('Employees').forEach(function (e) {
    const d = mobiles[firstName_(e.name)];
    if (!d || String(e.phone || '').replace(/\D/g, '').indexOf(d) >= 0) return;
    if (String(e.phone || '').trim()) return; // never overwrite a number typed in the dashboard
    patchRow_('Employees', e.id, { phone: d, updatedBy: user.email, updatedAt: new Date().toISOString() });
    n++;
  });
  return n;
}

function applySalarySheet_(user, info) {
  let n = 0;
  readTable_('Employees').forEach(function (e) {
    const s = info[String(e.name).split(/\s+/)[0].toLowerCase()];
    if (!s) return;
    const patch = {};
    if (Number(e.monthlySalary) !== s.salary) patch.monthlySalary = s.salary;
    if (s.joiningDate && !e.joiningDate) patch.joiningDate = s.joiningDate;
    if (Object.keys(patch).length) { patchRow_('Employees', e.id, Object.assign(patch, { updatedBy: user.email, updatedAt: new Date().toISOString() })); n++; }
  });
  return n;
}

function ensureNamed_(user, table, name, extra) {
  const key = String(name).trim().toLowerCase();
  let map = RUN_ && RUN_.named[table];
  if (!map) {
    map = {};
    readTable_(table).forEach(function (r) { const k = String(r.name).trim().toLowerCase(); if (!map[k]) map[k] = r.id; });
    if (RUN_) RUN_.named[table] = map;
  }
  if (map[key]) return map[key];
  if (table === 'Employees') {
    // "Ayush" (Salary Sheet) = "Ayush Kumar" (Day Book): same first name, only one such employee.
    const first = key.split(/\s+/)[0];
    const hits = Object.keys(map).filter(function (k) { return k.split(/\s+/)[0] === first; });
    if (first.length >= 3 && hits.length === 1) { map[key] = map[hits[0]]; return map[key]; }
  }
  const now = new Date().toISOString();
  const o = Object.assign({ id: newId_(table === 'Clients' ? 'CL' : 'EM'), name: name, status: table === 'Clients' ? 'Ongoing' : 'Active', notes: 'Created from the Day Book ' + DAYBOOK_TAG, createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now }, extra || {});
  if (table === 'Clients') { const v = sheet_('Clients').getDataRange().getValues(); o.clientCode = nextCode_(v, v[0].map(String), 'clientCode', 'UL-C-'); }
  if (table === 'Employees') {
    const v = sheet_('Employees').getDataRange().getValues();
    o.empCode = nextCode_(v, v[0].map(String), 'empCode', 'UL-E-');
    const s = (SALARY_INFO_ || {})[String(name).split(/\s+/)[0].toLowerCase()] || {};
    o.monthlySalary = s.salary || 0;
    if (s.designation) o.designation = s.designation;
    if (s.joiningDate) o.joiningDate = s.joiningDate;
    if (RUN_) RUN_.emps = null;
  }
  const lk = LockService.getScriptLock();
  const mine = !lk.hasLock();
  if (mine) lk.waitLock(30000);
  try { appendObj_(table, o); } finally { if (mine) lk.releaseLock(); }
  map[key] = o.id;
  return o.id;
}

function runEmployees_() {
  if (!RUN_) return readTable_('Employees');
  if (!RUN_.emps) RUN_.emps = readTable_('Employees');
  return RUN_.emps;
}

// Apply one classified line; returns { recordTable, recordId, amount }.
function applyLine_(user, c, ref) {
  if (c.parts && c.parts.length) {
    const done = c.parts.map(function (p) {
      const a = applyLine_(user, Object.assign({}, c, p, { parts: null, desc: c.desc + ' [part ' + inr_(p.amount) + ']' }), ref);
      return { t: a.recordTable, id: a.recordId, a: p.amount };
    });
    return { recordTable: 'MULTI', recordId: JSON.stringify(done), amount: c.amount };
  }
  const now = new Date().toISOString();
  const meta = { createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now };
  const note = 'Day Book ' + ref + ' ' + DAYBOOK_TAG;
  const add = function (table, o) {
    o.id = newId_(SCHEMA[table].prefix);
    Object.assign(o, meta);
    if (RUN_) runAdd_(table, o); else appendObj_(table, o);
    return { recordTable: table, recordId: o.id, amount: c.amount };
  };
  if (c.kind === 'payment') return add('ClientPayments', { date: c.date, clientId: ensureNamed_(user, 'Clients', c.client), amount: c.amount, mode: c.mode, reference: c.desc.slice(0, 200), notes: note });
  if (c.kind === 'site') return add('ClientWork', { date: c.date, clientId: ensureNamed_(user, 'Clients', c.client), costType: c.costType, description: c.desc.slice(0, 300), amount: c.amount, vendorPaid: 'Paid', notes: note });
  if (c.kind === 'office') {
    if (RUN_) { if (RUN_.cats.indexOf(c.category) < 0) { RUN_.cats.push(c.category); RUN_.catsChanged = true; } }
    else { const cats = readSettings_().lists.officeCategories; if (cats.indexOf(c.category) < 0) writeSettings_(user, [['list.officeCategories', cats.concat([c.category])]]); }
    return add('OfficeExpenses', { date: c.date, category: c.category, amount: c.amount, mode: c.mode, description: c.desc.slice(0, 300), notes: note });
  }
  if (c.kind === 'advance') return add('SalaryAdvances', { date: c.date, employeeId: ensureNamed_(user, 'Employees', c.employee), amount: c.amount, mode: c.mode, salaryMonth: c.salaryMonth, notes: note + ' ' + c.desc.slice(0, 150) });
  if (c.kind === 'expense') return add('EmployeeExpenses', { date: c.date, employeeId: c.employeeId, expenseType: c.expenseType, fromTo: c.desc.slice(0, 200), km: c.km || '', rate: c.rate || '', amount: c.amount, salaryMonth: c.salaryMonth, officeCategory: c.officeCategory || '', notes: 'From the "' + c.tab + '" tab ' + DAYBOOK_TAG });
  if (c.kind === 'exppay') return add('ExpensePayments', { date: c.date, employeeId: ensureNamed_(user, 'Employees', c.employee), amount: c.amount, mode: c.mode, salaryMonth: c.salaryMonth, notes: note + ' ' + String(c.desc || '').slice(0, 150) });
  if (c.kind === 'salary') {
    const empId = ensureNamed_(user, 'Employees', c.employee);
    if (RUN_) {
      const all = RUN_.sal;
      const p = Object.keys(all).map(function (k) { return all[k]; }).filter(function (x) { return x.employeeId === empId && x.salaryMonth === c.salaryMonth && !RUN_.salDel[x.id]; })[0];
      if (p) {
        p.paidAmount = Math.round((Number(p.paidAmount) + c.amount) * 100) / 100;
        p.netPayable = Math.max(Number(p.netPayable) || 0, p.paidAmount);
        if (c.date > p.paidDate) p.paidDate = c.date;
        if (!RUN_.salNew[p.id]) RUN_.salDirty[p.id] = true;
        return { recordTable: 'SalaryPayments', recordId: p.id, amount: c.amount };
      }
      const emp = runEmployees_().filter(function (x) { return x.id === empId; })[0] || {};
      const o = Object.assign({ id: newId_('SP'), salaryMonth: c.salaryMonth, employeeId: empId, baseSalary: Number(emp.monthlySalary) || c.amount, expenses: 0, advances: 0, deduction: 0, bonus: 0, netPayable: c.amount, paidAmount: c.amount, paidDate: c.date, mode: c.mode, notes: note }, meta);
      all[o.id] = o; RUN_.salNew[o.id] = true;
      return { recordTable: 'SalaryPayments', recordId: o.id, amount: c.amount };
    }
    const p = readTable_('SalaryPayments').filter(function (x) { return x.employeeId === empId && x.salaryMonth === c.salaryMonth; })[0];
    if (p) {
      const paid = Math.round((Number(p.paidAmount) + c.amount) * 100) / 100;
      patchRow_('SalaryPayments', p.id, { paidAmount: paid, netPayable: Math.max(Number(p.netPayable) || 0, paid), paidDate: c.date > p.paidDate ? c.date : p.paidDate, updatedBy: user.email, updatedAt: now });
      return { recordTable: 'SalaryPayments', recordId: p.id, amount: c.amount };
    }
    const emp = readTable_('Employees').filter(function (x) { return x.id === empId; })[0];
    return add('SalaryPayments', { salaryMonth: c.salaryMonth, employeeId: empId, baseSalary: Number(emp.monthlySalary) || c.amount, expenses: 0, advances: 0, deduction: 0, bonus: 0, netPayable: c.amount, paidAmount: c.amount, paidDate: c.date, mode: c.mode, notes: note });
  }
  return { recordTable: '', recordId: '', amount: c.amount };
}

// ---------------------------------------------------------------------------
// Employee expense tabs ("Divya Singh", "Saban Jha Exp Sheet", "Archit Conve
// Sheet", "Ayush", ...). Each tab whose first word is an employee's first name
// is scanned for lines: Date | Particulars | Dr amount, or Date | KM | Rate
// (conveyance, KM × rate). Advances, salary, totals and money given to the
// employee (CR) are skipped — those come from the Day Book.
// ---------------------------------------------------------------------------
const EXPENSE_TAB_SKIP = /\bsir\b|daily work|details|office exp|^sheet\s*\d*$|salary sheet|day ?book/i;

// A sheet set to US format saves a typed "06-11-2026" (6 Nov) as 11 June.
// When a real date cell has day ≤ 12 and the day/month-swapped date fits the
// lines around it far better (or the date is in the future), use the swap.
function fixSwapped_(date, near, far, close) {
  const m = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || Number(m[3]) > 12 || m[2] === m[3]) return date;
  const swapped = m[1] + '-' + m[3] + '-' + m[2];
  const day = 86400000;
  const t = function (x) { return new Date(x + 'T00:00:00').getTime(); };
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  if (date > today && swapped <= today) return swapped;
  if (!near) return date;
  const a = Math.abs(t(date) - t(near)), b = Math.abs(t(swapped) - t(near));
  if (far) return a > far * day && b < close * day && swapped <= today ? swapped : date;
  return a > 25 * day && b < a / 2 && swapped <= today ? swapped : date;
}

function cellDate_(v, near) {
  if (v instanceof Date) return isNaN(v) ? '' : fixSwapped_(Utilities.formatDate(v, TZ, 'yyyy-MM-dd'), near, 40, 30);
  const txt = String(v || '').trim();
  // "5 Nov 2026", "05-Nov-26", "5th Nov" (year from the dates around it)
  const w = txt.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s\-\/.,']*(\d{2,4})?$/i);
  if (w) {
    const mo = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(w[2].toLowerCase()) / 3 + 1;
    const yr = w[3] ? (w[3].length === 2 ? '20' + w[3] : w[3]) : String(near || Utilities.formatDate(new Date(), TZ, 'yyyy')).slice(0, 4);
    if (Number(w[1]) < 1 || Number(w[1]) > 31) return '';
    return yr + '-' + ('0' + mo).slice(-2) + '-' + ('0' + w[1]).slice(-2);
  }
  const m = txt.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})$/);
  if (!m) return '';
  const y = m[3].length === 2 ? '20' + m[3] : m[3];
  if (Number(m[2]) > 12 || Number(m[1]) > 31) return '';
  return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
}
function cellNum_(v) {
  if (v === '' || v === null || v === undefined || v instanceof Date) return null;
  const n = Number(String(v).replace(/^\s*(rs\.?|inr)\s*/i, '').replace(/\/-\s*$/, '').replace(/[₹,\s]/g, ''));
  return isNaN(n) ? null : n;
}
function isText_(v) { return typeof v === 'string' && v.trim() !== '' && cellNum_(v) === null && !cellDate_(v); }

function expenseTabs_(ss, dayBookTab) {
  const emps = runEmployees_();
  const out = [];
  ss.getSheets().forEach(function (sh) {
    const name = sh.getName();
    if (name === dayBookTab || SCHEMA[name]) return;
    if (EXPENSE_TAB_SKIP.test(name)) {
      // "<Name> Sir" tabs are skipped, unless the tab is an expense sheet (Dr Amount column), e.g. "Vibhuti Sir"
      if (!/\bsir\b/i.test(name) || /daily work|details|office exp|salary sheet|day ?book/i.test(name)) return;
      const top = sh.getLastRow() ? sh.getRange(1, 1, Math.min(6, sh.getLastRow()), Math.min(10, Math.max(sh.getLastColumn(), 1))).getValues() : [];
      if (!top.some(function (r) { return r.some(function (x) { return /^dr\.? ?amount$/i.test(String(x).trim()); }); })) return;
    }
    const first = name.trim().split(/\s+/)[0].toLowerCase();
    if (first.length < 3) return;
    const same = function (a, b) { const n = function (x) { return x.replace(/^aa/, 'a').replace(/oo/g, 'u'); }; return a === b || n(a) === n(b); };
    const emp = emps.filter(function (e) { return same(String(e.name).trim().split(/\s+/)[0].toLowerCase(), first); })[0];
    if (emp) out.push({ sh: sh, name: name, emp: emp });
  });
  return out;
}

function parseExpenseTab_(tab, defaultRate) {
  const sh = tab.sh;
  const last = sh.getLastRow();
  const width = Math.min(Math.max(sh.getLastColumn(), 1), 30);
  if (last < 2) return [];
  const v = sh.getRange(1, 1, last, width).getValues();
  const lines = [];
  // The middle of the dates that cannot be misread (day > 12, or typed as text)
  // tells which month this tab is about; it is used to spot swapped day/month.
  const sure = [];
  v.forEach(function (row) {
    row.forEach(function (x) {
      if (x instanceof Date && !isNaN(x) && x.getDate() > 12) sure.push(Utilities.formatDate(x, TZ, 'yyyy-MM-dd'));
      else if (!(x instanceof Date) && cellDate_(x)) sure.push(cellDate_(x));
    });
  });
  sure.sort();
  const anchor = sure.length ? sure[Math.floor(sure.length / 2)] : '';
  const seenAt = {};
  const tableAt = {};
  const lastDate = {};
  const tabAdv = [];
  lines.advances = tabAdv;
  const used = {};
  const skipped = [];
  lines.skipped = skipped;
  const day = 86400000;
  const ms = function (x) { return new Date(x + 'T00:00:00').getTime(); };
  // A wrong year typed in the sheet (e.g. 05-11-2025 in the Nov 2026 list) → the year of the dates around it.
  const fixYear = function (date) {
    if (!anchor || Math.abs(ms(date) - ms(anchor)) < 200 * day) return date;
    const y = Number(anchor.slice(0, 4));
    const best = [y - 1, y, y + 1].map(function (yy) { return yy + date.slice(4); }).sort(function (p, q) { return Math.abs(ms(p) - ms(anchor)) - Math.abs(ms(q) - ms(anchor)); })[0];
    return Math.abs(ms(best) - ms(anchor)) < 60 * day ? best : date;
  };
  v.forEach(function (row, ri) {
    row.forEach(function (x, ci) { if (String(x).trim().toLowerCase() === 'date') { tableAt[ci] = ri; delete lastDate[ci]; } });
    if (row.some(function (x) { return APP_MARK_.test(String(x).trim()); })) return; // written by the dashboard (already a record)
    for (let c = 0; c < row.length; c++) {
      let date = cellDate_(row[c], anchor);
      // a second line of the same day is often written without the date again
      if (!date && String(row[c]).trim() === '' && tableAt[c] !== undefined && tableAt[c] < ri && lastDate[c] &&
        isText_(row[c + 1]) && !/total|balance|^paid$/i.test(String(row[c + 1])) && (cellNum_(row[c + 2]) > 0 || cellNum_(row[c + 3]) > 0)) date = lastDate[c];
      if (!date) continue;
      const typed = date;
      date = fixYear(date);
      lastDate[c] = date;
      const startCol = c;
      const a = row[c + 1], b = row[c + 2], d = row[c + 3], e = row[c + 4];
      let line = null;
      if (isText_(a)) {
        const text = String(a).trim();
        const km = cellNum_(b), rate = cellNum_(d);
        if (km && rate && rate <= 20 && km > rate) { line = { desc: text, km: km, rate: rate, amount: cellNum_(e) || Math.round(km * rate) }; c += 4; }
        else if (cellNum_(b)) { line = { desc: text, amount: cellNum_(b) }; c += 2; }
        else if (/^[-\s]*$/.test(String(b)) && /^[-\s]*$/.test(String(d)) && cellNum_(e)) { line = { desc: text, amount: cellNum_(e) }; c += 4; }
        else if (cellNum_(d) > 0 && /\bexp|office|water|milk|tea\b|coffee|stationer|clean/i.test(text) && !/advance|\badv\b|paid|received|salary|total|imprest|cash payment/i.test(text)) {
          // CR column, but it is something the employee paid for (e.g. "Office Water Exp" in
          // a tab where Dr = advances taken): the company owes it back → an expense.
          line = { desc: text, amount: cellNum_(d) }; c += 3;
        } else {
          // CR only = money given to the employee (an advance if it says so)
          if (/advance|\badv\b/i.test(text) && cellNum_(d) > 0) tabAdv.push({ date: date, amount: cellNum_(d) });
          else if (cellNum_(d) > 0 && !/paid|received|salary|total|imprest|cash|payment|balance|given/i.test(text)) skipped.push({ row: ri + 1, date: date, text: text, amount: cellNum_(d), reason: 'Amount is in the Cr column (money given to the employee), so it is not counted as an expense' });
          used[ri] = true;
          c += 3; continue;
        }
        if (/advance|\badv\b/i.test(text) && !/salary paid/i.test(text)) tabAdv.push({ date: date, amount: line.amount });
        if (/advance|\badv\b|salary|total|imprest|^paid$|^done$/i.test(text)) { used[ri] = true; continue; }
      } else if (cellNum_(a)) {
        const km = cellNum_(a);
        const rate = cellNum_(b) && cellNum_(b) <= 20 ? cellNum_(b) : defaultRate;
        const amt = cellNum_(b) && cellNum_(b) <= 20 ? (cellNum_(d) || Math.round(km * rate)) : Math.round(km * rate);
        const where = isText_(e) ? String(e).trim() : '';
        line = { desc: 'Conveyance' + (where ? ' — ' + where : ''), km: km, rate: rate, amount: amt };
        c += where ? 4 : 3;
      }
      if (!line || !(line.amount > 0)) continue;
      // The same line copied into a second table of the tab (e.g. a conveyance
      // summary next to the expense list) is counted once.
      const dupKey = date + '|' + line.amount + '|' + (line.km || '');
      const table = startCol + ':' + (tableAt[startCol] === undefined ? '-' : tableAt[startCol]);
      used[ri] = true;
      if (seenAt[dupKey] !== undefined && seenAt[dupKey] !== table) {
        skipped.push({ row: ri + 1, date: date, text: line.desc, amount: line.amount, reason: 'Same date and amount as a line in the other table of this tab, so it is counted once. If these are two different expenses, change one of them a little (e.g. the date).' });
        continue;
      }
      seenAt[dupKey] = table;
      if (typed !== date) line.desc += ' (year in sheet ' + typed.slice(0, 4) + ')';
      line.date = date;
      line.row = ri + 1;
      line.table = table;
      line.salaryMonth = cycleOf_(date); // 10th–9th salary month
      lines.push(line);
    }
  });
  // Rows with words and an amount that no rule above understood (no date, odd format…).
  const firstHead = Math.min.apply(null, Object.keys(tableAt).map(function (k) { return tableAt[k]; }).concat([1e9]));
  v.forEach(function (row, ri) {
    if (used[ri] || ri <= firstHead) return;
    if (row.some(function (x) { return APP_MARK_.test(String(x).trim()); })) return;
    const text = row.filter(function (x) { return isText_(x); }).map(function (x) { return String(x).trim(); }).join(' ');
    const amt = row.map(cellNum_).filter(function (n) { return n > 0; })[0];
    if (!text || !amt || /total|balance|advance|\badv\b|salary|imprest|particulars|^date|paid|received|km|rate|amount/i.test(text)) return;
    skipped.push({ row: ri + 1, date: '', text: text, amount: amt, reason: 'No date the dashboard can read on this row' });
  });
  return lines;
}

// Something an employee bought for the office with their own money → office category ('' = not for the office).
function officeCategoryOf_(desc, cats) {
  const t = String(desc || '').toLowerCase();
  if (/\bsite\b|client|meeting|metting|to office|office to|rapido|repido|auto|cab|metro|bus\b|train|travel|convey/.test(t)) return '';
  const pick = function (re, name) { return re.test(t) ? (cats.filter(function (c) { return c.toLowerCase() === name.toLowerCase(); })[0] || name) : ''; };
  return pick(/milk|sugar|coffe|\btea\b|chai|biscu|\bcups?\b|spoon|spon|pantry|snack/, 'Tea / Coffee / Milk / Sugar') ||
    pick(/water/, 'Water Bottle') ||
    pick(/stationer|\bpens?\b|\bcopy\b|paper|printing|print out|register|file cover/, 'Stationery') ||
    pick(/clean|phenyl|broom|harpic|soap/, 'Cleaning') ||
    pick(/repair|battery|bulb|plumb|electrician/, 'Repair & Maintenance') ||
    (/for (the )?office|office use|office exp|office purchase/.test(t) ? 'Other' : '');
}

// A line in an employee's tab with the wrong month (e.g. "05-10-2026" written for
// 5 Nov): if the Day Book has the same amount for that employee on the same day
// of a month next to it, the Day Book date is right. The other lines of that
// table written in the same wrong month are moved by the same number of months.
const STOP_WORDS_ = ['being', 'payment', 'paid', 'upi', 'neft', 'imps', 'rtgs', 'cash', 'bank', 'the', 'and', 'for', 'from', 'with', 'advance', 'adv', 'salary', 'amount', 'site', 'sir', 'company'];
function fixTabDatesFromDayBook_(lines, empName) {
  if (!DAYBOOK_LINES_.length) return;
  const first = firstName_(empName);
  const day = 86400000;
  const t = function (x) { return new Date(x + 'T00:00:00').getTime(); };
  const shift = {}; // table|yyyy-MM → months to add
  lines.forEach(function (l) {
    if (l.km) return;
    const hit = DAYBOOK_LINES_.filter(function (d) {
      if (Math.abs(d.dr - l.amount) > 0.5 || d.date === l.date || d.date.slice(8) !== l.date.slice(8)) return false;
      const gap = Math.abs(t(d.date) - t(l.date));
      const text = (d.narration + ' ' + d.remarks).toLowerCase();
      if (!(gap > 20 * day && gap < 70 * day && text.indexOf(first) >= 0)) return false;
      // and they talk about the same thing: at least 2 words in common (names, amounts, items)
      const words = function (x) { return String(x).toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3 && STOP_WORDS_.indexOf(w) < 0 && w !== first; }); };
      const tw = words(text);
      return words(l.desc).filter(function (w, i, arr) { return arr.indexOf(w) === i && tw.indexOf(w) >= 0; }).length >= 2;
    })[0];
    if (!hit) return;
    const months = (Number(hit.date.slice(0, 4)) - Number(l.date.slice(0, 4))) * 12 + Number(hit.date.slice(5, 7)) - Number(l.date.slice(5, 7));
    shift[l.table + '|' + l.date.slice(0, 7)] = months;
    l.fixedFrom = l.date;
    l.date = hit.date;
  });
  if (!Object.keys(shift).length) return;
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  lines.forEach(function (l) {
    const months = shift[l.table + '|' + l.date.slice(0, 7)];
    if (l.fixedFrom || !months) return;
    const d = new Date(l.date + 'T00:00:00');
    d.setMonth(d.getMonth() + months);
    const nd = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
    if (nd <= today) { l.fixedFrom = l.date; l.date = nd; }
  });
  lines.forEach(function (l) { if (l.fixedFrom) { l.salaryMonth = cycleOf_(l.date); l.desc = l.desc + ' (date in sheet ' + l.fixedFrom + ')'; } });
}

function expenseLines_(ss, dayBookTab) {
  const cats = readSettings_().lists.officeCategories || [];
  const rate = Number(readSettings_().company.perKmRate) || 3;
  const out = [];
  expenseTabs_(ss, dayBookTab).forEach(function (t) {
    const seen = {};
    const parsed = parseExpenseTab_(t, rate);
    fixTabDatesFromDayBook_(parsed, t.emp.name);
    if (parsed.skipped && parsed.skipped.length) {
      TAB_SKIPPED_[t.emp.id] = (TAB_SKIPPED_[t.emp.id] || []).concat(parsed.skipped.map(function (x) { return Object.assign({ tab: t.name }, x); })).slice(0, 50);
    }
    (parsed.advances || []).forEach(function (a) {
      const m = cycleOf_(a.date);
      const o = TAB_ADVANCES_[m] = TAB_ADVANCES_[m] || {};
      o[t.emp.id] = (o[t.emp.id] || 0) + a.amount;
    });
    parsed.forEach(function (l) {
      const sig = [t.name, l.date, l.desc, l.amount, l.km || ''].join('|');
      seen[sig] = (seen[sig] || 0) + 1;
      const key = 'XS-' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, sig, Utilities.Charset.UTF_8)).replace(/[^A-Za-z0-9]/g, '').slice(0, 12) + '-' + seen[sig];
      out.push(Object.assign(l, {
        officeCategory: l.km ? '' : officeCategoryOf_(l.desc, cats),
        key: key, kind: 'expense', tab: t.name, employeeId: t.emp.id, employee: t.emp.name,
        expenseType: l.km ? 'Bike Travel (per km)' : /cab|auto|rapido|repido|uber|ola\b/i.test(l.desc) ? 'Auto / Cab' : /coffe|tea|milk|food|snack|biscut|sugar|lunch|chai/i.test(l.desc) ? 'Food' : 'Other',
      }));
    });
  });
  return out;
}

function syncDayBook_(user) {
  user = user || { email: 'auto-sync', name: 'Auto sync', role: 'Admin' };
  try {
    return syncDayBookRun_(user);
  } catch (e) {
    RUN_ = null;
    const msg = String(e && e.message || e).slice(0, 300);
    try {
      const cur = readSettings_().mirror;
      writeSettings_(user, [['mirror', Object.assign(cur, { lastError: msg, lastErrorAt: new Date().toISOString() })]]);
      audit_(user, 'sync failed', 'Day Book', '', msg);
    } catch (e2) { /* ignore */ }
    throw e;
  }
}

function syncDayBookRun_(user) {
  const settings = readSettings_();
  const cfg = settings.mirror;
  if (!cfg.readEnabled) throw err_('Turn on “Read the Day Book into the dashboard” first');
  // Only one sync at a time. Reading the sheets happens WITHOUT the data lock,
  // so saving a salary or expense never waits for a sync; the lock is held only
  // for the few seconds the sync writes.
  if (!claimSync_()) return { busy: true, added: 0, changed: 0, removed: 0, summary: 'Another Day Book sync is already running — it will finish in a moment.' };
  const lock = LockService.getScriptLock();
  const res = { added: 0, changed: 0, removed: 0, ignored: 0, unchanged: 0, expenses: 0, tabs: [] };
  // Google stops a run after 6 minutes. Stop taking new lines after ~4 minutes,
  // save what is done, and let the next run carry on from there.
  const t0 = Date.now();
  const BUDGET = SYNC_BUDGET_MS_;
  const timing = [];
  const mark = function (what) { timing.push(what + ' ' + Math.round((Date.now() - t0) / 100) / 10 + 's'); };
  const overBudget = function () { return Date.now() - t0 > BUDGET; };
  try {
    const m = mirrorSheet_(cfg, true);
    mark('open');
    if (!m.sh) res.noDayBook = true;
    startRun_();
    // A file import of the same Day Book would double everything. Its rows are
    // removed in the same write as the new ones, so nothing goes missing if the
    // run stops half way.
    const oldImports = m.sh ? (settings.imports || []).filter(function (i) { return !i.undone && /^DAYBOOK/.test(i.tag); }) : [];
    oldImports.forEach(function (i) {
      const mark = tagOf_(i.tag);
      IMPORT_TABLES.forEach(function (t) {
        (t === 'SalaryPayments' ? Object.keys(RUN_.sal).map(function (k) { return RUN_.sal[k]; }) : readTable_(t)).forEach(function (r) {
          if (String(r.notes || '').indexOf(mark) < 0) return;
          if (t === 'SalaryPayments') RUN_.salDel[r.id] = true; else runDel_(t, r.id);
        });
      });
      res.undoneImport = i.tag;
    });
    SALARY_MONTHS_ = {};
    TAB_ADVANCES_ = {};
    TAB_SKIPPED_ = {};
    PERSON_LEDGER_ = {};
    DAYBOOK_LINES_ = [];
    const rules = dayBookRules_();
    SALARY_INFO_ = readSalarySheet_(m.ss);
    const links = {};
    readTable_('DayBookLinks').forEach(function (l) { links[l.id] = l; });
    const overrides = settingJson_('monthOverrides', {});
    mark('read');
    const seen = {};
    const now = new Date().toISOString();
    const relink = function (id, c, a, h, old) {
      const rec = { id: id, hash: h, kind: c.kind, recordTable: a.recordTable, recordId: a.recordId, amount: c.amount, date: c.date, summary: linkSummary_(c), note: String(c.desc || '').slice(0, 160), createdBy: old ? old.createdBy : user.email, createdAt: old ? old.createdAt : now, updatedBy: user.email, updatedAt: now };
      if (old) runDel_('DayBookLinks', id);
      runAdd_('DayBookLinks', rec);
    };
    if (m.sh) {
      const hashCol = m.refCol + 1;
      if (String(m.sh.getRange(1, hashCol).getValue()) !== 'App Sync') m.sh.getRange(1, hashCol).setValue('App Sync').setFontWeight('bold');
      const last = m.sh.getLastRow();
      const refVals = last > 1 ? m.sh.getRange(2, m.refCol, last - 1, 2).getValues() : [];
      let refsChanged = false;
      DAYBOOK_LINES_ = readDayBookLines_(m);
      DAYBOOK_LINES_.forEach(function (l) {
        if (res.more) return;
        if (l.ref && !/^DB-/.test(l.ref)) return; // written by the dashboard itself
        if (!(l.ref && links[l.ref]) && overBudget()) { res.more = true; return; }
        const h = lineHash_(l);
        const c = applyMonthOverride_(classifyLine_(l, rules), l.ref && overrides[l.ref]);
        if (l.ref && links[l.ref] && !seen[l.ref]) {
          seen[l.ref] = true;
          if (links[l.ref].hash === h && links[l.ref].summary === linkSummary_(c)) {
            res.unchanged++;
            if (!links[l.ref].note && c.desc) relink(l.ref, c, links[l.ref], h, links[l.ref]); // fill in the words once
            return;
          }
          revertLink_(user, links[l.ref]);
          relink(l.ref, c, applyLine_(user, c, l.ref), h, links[l.ref]);
          refVals[l.row - 2][1] = h; refsChanged = true;
          res.changed++;
          return;
        }
        const ref = newId_('DB');
        relink(ref, c, applyLine_(user, c, ref), h, null);
        refVals[l.row - 2][0] = ref; refVals[l.row - 2][1] = h; refsChanged = true;
        seen[ref] = true;
        if (c.kind === 'ignore') res.ignored++; else res.added++;
      });
      if (refsChanged) m.sh.getRange(2, m.refCol, refVals.length, 2).setValues(refVals);
      mark('day book');
    }
    // Everyone in the Salary Sheet becomes an employee (so My account works for all).
    lock.waitLock(30000);
    try {
      Object.keys(SALARY_INFO_).forEach(function (k) { ensureNamed_(user, 'Employees', SALARY_INFO_[k].name); });
      RUN_.emps = null;
      res.salaryUpdated = applySalarySheet_(user, SALARY_INFO_);
      res.phonesAdded = applyEmployeeMobiles_(user, readEmployeeMobiles_(m.ss));
    } finally { lock.releaseLock(); }
    mark('salary sheet');
    if (cfg.expenseTabs !== false && !res.more && overBudget()) res.more = true;
    if (cfg.expenseTabs !== false && !res.more) {
      const tabs = {};
      const expLines = expenseLines_(m.ss, m.sh ? m.sh.getName() : cfg.tab);
      try { PERSON_LEDGER_ = personLedger_(DAYBOOK_LINES_, expLines); } catch (e) { PERSON_LEDGER_ = {}; }
      const tabIgnore = settingJson_('tabIgnore', {});
      expLines.forEach(function (l) {
        if (tabIgnore[l.key]) return; // a copy of an entry made in the dashboard — the dashboard entry is kept
        tabs[l.tab] = (tabs[l.tab] || 0) + 1;
        seen[l.key] = true;
        res.expenses++;
        const summary = linkSummary_(l);
        if (links[l.key] && links[l.key].summary === summary) { res.unchanged++; return; }
        if (links[l.key]) revertLink_(user, links[l.key]);
        relink(l.key, l, applyLine_(user, l, l.key), l.key, links[l.key]);
        if (links[l.key]) res.changed++; else res.added++;
      });
      res.tabs = Object.keys(tabs).map(function (t) { return t + ' (' + tabs[t] + ')'; });
      mark('expense tabs');
    }
    Object.keys(links).forEach(function (id) {
      if (seen[id] || res.more) return; // a partial run removes nothing
      if (/^DB-/.test(id) && !m.sh) return; // Day Book tab missing: keep everything
      if (/^XS-/.test(id) && cfg.expenseTabs === false) return;
      revertLink_(user, links[id]);
      runDel_('DayBookLinks', id);
      res.removed++;
    });
    lock.waitLock(30000);
    try {
      flushRun_(user); res.monthsFixed = fixMonths_();
      if (!res.more) { try { res.written = mirrorBackfill_(); } catch (e) { res.writeError = String(e && e.message || e).slice(0, 120); } }
    } finally { lock.releaseLock(); }
    mark('saved');
  } finally {
    RUN_ = null;
    releaseSync_();
  }
  res.timing = timing.join(', ');
  const summary = (res.noDayBook ? 'No "' + cfg.tab + '" tab found. ' : '') + res.added + ' added, ' + res.changed + ' changed, ' + res.removed + ' removed, ' + res.ignored + ' ignored' + (res.expenses ? ', ' + res.expenses + ' employee expense lines read from ' + res.tabs.length + ' tabs' : '') + (res.salaryUpdated ? ', ' + res.salaryUpdated + ' salaries updated from the Salary Sheet' : '') + (res.undoneImport ? ' (old file import ' + res.undoneImport + ' replaced)' : '') + (res.written ? ', ' + res.written + ' dashboard entries written to the sheet' : '') + (res.more ? ' — part done, continuing' : '') + ' · took ' + res.timing;
  const after = readSettings_();
  const entries = [['mirror', Object.assign(after.mirror, { lastSync: new Date().toISOString(), lastResult: summary, lastError: '' })]];
  if (Object.keys(SALARY_MONTHS_).length) entries.push(['salarySheet', SALARY_MONTHS_]);
  if (cfg.expenseTabs !== false && !res.more) entries.push(['tabAdvances', TAB_ADVANCES_], ['tabSkipped', TAB_SKIPPED_], ['personLedger', PERSON_LEDGER_]);
  if (!res.more && DAYBOOK_LINES_.length) { try { entries.push(['autoDoubts', autoDoubts_(DAYBOOK_LINES_, dayBookRules_())]); } catch (e) { /* keep the last list */ } }
  if (res.undoneImport) entries.push(['imports', after.imports.map(function (i) { if (!i.undone && /^DAYBOOK/.test(i.tag)) { i.undone = new Date().toISOString(); i.undoneBy = user.email; } return i; })]);
  writeSettings_(user, entries);
  if (res.added || res.changed || res.removed) audit_(user, 'sync', 'Day Book', '', summary);
  return Object.assign(res, { summary: summary });
}

// An expense or advance always counts in the salary month (10th–9th) of its date.
// Entries saved earlier with another month are put right (one write per tab).
function fixMonths_() {
  let n = 0;
  ['EmployeeExpenses', 'SalaryAdvances'].forEach(function (t) {
    const sh = sheet_(t);
    const values = sh.getDataRange().getValues();
    if (values.length < 2) return;
    const head = values[0].map(String);
    const dc = head.indexOf('date'), mc = head.indexOf('salaryMonth');
    if (dc < 0 || mc < 0) return;
    const sc = head.indexOf('monthSet'), nc = head.indexOf('notes');
    const col = values.slice(1).map(function (r) {
      // keep a month chosen by hand, and Day Book lines (the sync sets those)
      if ((sc >= 0 && String(r[sc]) === '1') || (nc >= 0 && /\[daybook\]/.test(String(r[nc])))) return [r[mc] instanceof Date ? Utilities.formatDate(r[mc], TZ, 'yyyy-MM') : r[mc]];
      const ds = r[dc] instanceof Date ? Utilities.formatDate(r[dc], TZ, 'yyyy-MM-dd') : String(r[dc]).slice(0, 10);
      const d = /^\d{4}-\d{2}-\d{2}$/.test(ds) ? cycleOf_(ds) : '';
      const m = r[mc] instanceof Date ? Utilities.formatDate(r[mc], TZ, 'yyyy-MM') : String(r[mc]).slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(d) && d !== m) { n++; return [d]; }
      return [r[mc] instanceof Date ? m : r[mc]];
    });
    if (n) sh.getRange(2, mc + 1, col.length, 1).setNumberFormat('@').setValues(col);
  });
  return n;
}

// ❓ "To check": an entry someone is not sure about (key = the Day Book ref DB-… or the record id).
function setDoubt_(user, key, note) {
  needRole_(user, WRITE_ROLES);
  key = String(key || '').slice(0, 60);
  if (!key) throw err_('Missing entry');
  const all = settingJson_('doubts', {});
  if (note) all[key] = { note: String(note).slice(0, 200), by: user.email, at: new Date().toISOString() }; else delete all[key];
  writeSettings_(user, [['doubts', all]]);
  return { doubts: all };
}
// Day Book lines the dashboard is not sure about, found on every sync:
//  - money paid to an employee but booked as a site / office cost (transport? expense? advance?)
//  - a date out of order (typed well before the lines around it, e.g. 10-02 for 11-02)
function autoDoubts_(lines, rules) {
  const out = {};
  // staff only: directors / VPs paying from their own account is their account with the company, not a doubt
  const firsts = runEmployees_().filter(function (e) { return !LEDGER_TITLES_.test(e.designation || '') && e.status !== 'Inactive'; })
    .map(function (e) { return firstName_(e.name).replace(/oo/g, 'u'); })
    .filter(function (f) { return f.length >= 4 && !/^(office|rent|electricity|water|total|cleaning|staff)$/.test(f); });
  const alias = { afjal: 'afzal' };
  const typed = readTable_('SalaryPayments').filter(function (sp) { return !/\[daybook\]/.test(sp.notes || '') && Number(sp.paidAmount) > 0; });
  lines.forEach(function (l) {
    if (!l.ref || !/^DB-/.test(l.ref)) return;
    const c = classifyLine_(l, rules);
    const words = (l.narration + ' ' + l.remarks).toLowerCase().replace(/oo/g, 'u').split(/[^a-z]+/).map(function (w) { return alias[w] || w; });
    const travel = /driver|transport|travel|petrol|fuel|convey|conveyance|\bauto\b|\bcab\b|staff/i.test(l.narration + ' ' + l.remarks);
    if ((c.kind === 'site' || c.kind === 'office') && l.dr && travel && firsts.some(function (f) { return words.indexOf(f) >= 0; }) && !/advance|salary|\badv\b/i.test(l.narration + ' ' + l.remarks)) {
      out[l.ref] = 'Paid to an employee but counted as a ' + (c.kind === 'site' ? 'site' : 'office') + ' cost — transport / expense, or an advance?';
    }
    // Bank note says salary, the line names a staff member, but it still counts as a site / office cost
    if ((c.kind === 'site' || c.kind === 'office') && l.dr && /\bsal(ary)?\b/i.test(l.narration + ' ' + l.remarks) && firsts.some(function (f) { return words.indexOf(f) >= 0; })) {
      out[l.ref] = (out[l.ref] ? out[l.ref] + ' · ' : '') + 'Bank note says salary but counted as a ' + (c.kind === 'site' ? 'site' : 'office') + ' cost — whose salary, or site cash?';
    }
    // A bank payment to someone whose salary of that month was already entered in the dashboard as one payment
    const kinds = c.parts ? c.parts : [c];
    kinds.forEach(function (p) {
      if (p.kind !== 'salary' && p.kind !== 'advance') return;
      const emp = runEmployees_().filter(function (e) { return String(e.name || '').toLowerCase() === String(p.employee || '').toLowerCase(); })[0];
      if (!emp) return;
      const prev = workMonthOf_(l.date);
      typed.filter(function (sp) {
        if (sp.employeeId !== emp.id || (sp.salaryMonth !== prev && sp.salaryMonth !== p.salaryMonth)) return false;
        // paid after that month ended (from the 10th of the next month), near the dashboard payment
        const y = Number(sp.salaryMonth.slice(0, 4)), m = Number(sp.salaryMonth.slice(5, 7));
        const payFrom = (m === 12 ? (y + 1) + '-01' : y + '-' + ('0' + (m + 1)).slice(-2)) + '-10';
        return l.date >= payFrom && (!sp.paidDate || Math.abs(new Date(l.date + 'T00:00:00') - new Date(String(sp.paidDate).slice(0, 10) + 'T00:00:00')) / 864e5 <= 31);
      }).forEach(function (sp) {
        out[l.ref] = (out[l.ref] ? out[l.ref] + ' · ' : '') + monthName_(sp.salaryMonth) + ' salary of ' + emp.name + ' was already entered in the dashboard (' + inr_(Number(sp.paidAmount) || 0) + (sp.paidDate ? ' on ' + sp.paidDate : '') + ') — is this bank payment part of it? Then it is counted twice.';
      });
    });
  });
  // Date out of order: a short run of lines (≤4, dates within 3 days) far from the lines on BOTH sides,
  // and not in order between them. A block of older lines typed later (catch-up) runs in order: not flagged.
  const dd = function (a, b) { return Math.abs(new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 864e5; };
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j + 1 < lines.length && dd(lines[j + 1].date, lines[i].date) <= 3) j++;
    const before = i > 0 ? lines[i - 1].date : '', after = j + 1 < lines.length ? lines[j + 1].date : '';
    const d = lines[i].date;
    // the last lines of the book only have lines above them: flag when well before those
    const far = before && dd(d, before) >= 20 && (after ? dd(d, after) >= 20 : d < before);
    const between = before && after && before <= d && d <= after;
    if (j - i < 4 && far && !between) {
      const near = !after || before > after ? before : after;
      for (let k = i; k <= j; k++) {
        const l = lines[k];
        if (!l.ref || !/^DB-/.test(l.ref)) continue;
        const fix = l.date.slice(0, 4) !== near.slice(0, 4) ? near.slice(0, 4) + l.date.slice(4) : '';
        out[l.ref] = (out[l.ref] ? out[l.ref] + ' · ' : '') + 'Date ' + l.date + ' is out of order (lines around it are ' + near + ')' + (fix ? ' — year typed wrong? probably ' + fix : ' — typed wrong (e.g. 10-02 for 11-02), or entered late?');
      }
    }
    i = j + 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Start fresh (Admin): every entry is removed — in the dashboard and in the accountant's
// sheet — so the books can be typed again from the start. Employees, clients, estimates,
// logins, rules and guides stay. A full copy of both files is saved in Drive first.
// ---------------------------------------------------------------------------
const FRESH_TABLES_ = ['MoneyIn', 'MoneyOut', 'ClientWork', 'ClientPayments', 'OfficeExpenses', 'EmployeeExpenses', 'SalaryAdvances', 'SalaryPayments', 'ExpensePayments', 'DayBookLinks', 'Attendance', 'LeaveRequests', 'Documents'];
const FRESH_SETTINGS_ = ['salarySheet', 'tabAdvances', 'tabSkipped', 'personLedger', 'bankPayees', 'autoDoubts', 'doubts', 'monthOverrides', 'tabIgnore', 'imports'];
function clearBelow_(sh, headRow) {
  const last = sh.getLastRow();
  if (last > headRow) sh.getRange(headRow + 1, 1, last - headRow, Math.max(sh.getMaxColumns(), 1)).clearContent();
}
function startFresh_(user, confirm) {
  needRole_(user, ['Admin']);
  if (String(confirm || '').trim().toUpperCase() !== 'DELETE ALL') throw err_('Type DELETE ALL to confirm');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const cfg = readSettings_().mirror;
    const office = ss_();
    let linked = null;
    if (cfg.spreadsheetId) { try { linked = SpreadsheetApp.openById(cfg.spreadsheetId); } catch (e) { throw err_('Cannot open the accountant\'s spreadsheet — nothing was removed.'); } }
    if (linked && linked.getId() === office.getId()) linked = null;
    // 1. a full copy of both files first; if that fails, nothing is removed
    const stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH.mm');
    const backups = [];
    try {
      backups.push(DriveApp.getFileById(office.getId()).makeCopy('BACKUP ' + stamp + ' — ' + office.getName()).getName());
      if (linked) backups.push(DriveApp.getFileById(linked.getId()).makeCopy('BACKUP ' + stamp + ' — ' + linked.getName()).getName());
    } catch (e) {
      throw err_('Could not save the backup copy in Drive, so nothing was removed: ' + String(e && e.message || e).slice(0, 150));
    }
    // 2. dashboard entries
    const counts = {};
    FRESH_TABLES_.forEach(function (t) {
      const sh = office.getSheetByName(t);
      if (!sh) return;
      counts[t] = Math.max(0, sh.getLastRow() - 1);
      clearBelow_(sh, 1);
    });
    // 3. the accountant's sheet: Day Book, Salary Sheet and each employee's expense tab (headers stay)
    const cleared = [];
    const tabName = cfg.tab || 'Day Book';
    const book = linked || office;
    RUN_ = null; TABLE_MEMO_ = null;
    const db = book.getSheetByName(tabName);
    if (db) { clearBelow_(db, 1); cleared.push(tabName); }
    // an old copy of the Day Book in the office sheet would be read instead of the empty one: removed (it is in the backup)
    if (linked && office.getSheetByName(tabName)) { office.deleteSheet(office.getSheetByName(tabName)); cleared.push('old ' + tabName + ' copy in the office sheet'); }
    [book, linked ? office : null].forEach(function (b) {
      const sal = b && b.getSheetByName('Salary Sheet');
      if (sal) { sal.getRange(1, 1, Math.max(sal.getLastRow(), 1), Math.max(sal.getMaxColumns(), 1)).clearContent(); cleared.push('Salary Sheet' + (b === office && linked ? ' (office copy)' : '')); }
    });
    // every other tab of the accountant's file with entries (employee expense tabs, office exp, client / contractor
    // ledgers…): the rows under its header go. Only the details tabs (company, employees) stay as they are.
    if (linked) linked.getSheets().forEach(function (sh) {
      const name = sh.getName();
      if (name === tabName || name === 'Salary Sheet' || SCHEMA[name] || /^details\b/i.test(name) || !sh.getLastRow()) return;
      const top = sh.getRange(1, 1, Math.min(8, sh.getLastRow()), Math.min(12, Math.max(sh.getLastColumn(), 1))).getValues();
      let head = 0;
      top.forEach(function (r, i) { if (!head && r.some(function (x) { return String(x).trim().toLowerCase() === 'date'; })) head = i + 1; });
      if (sh.getLastRow() <= (head || 1)) return;
      clearBelow_(sh, head || 1);
      cleared.push(name);
    });
    else expenseTabs_(book, tabName).forEach(function (t) {
      const top = t.sh.getLastRow() ? t.sh.getRange(1, 1, Math.min(8, t.sh.getLastRow()), Math.min(12, Math.max(t.sh.getLastColumn(), 1))).getValues() : [];
      let head = 0;
      top.forEach(function (r, i) { if (!head && r.some(function (x) { return String(x).trim().toLowerCase() === 'date'; })) head = i + 1; });
      clearBelow_(t.sh, head || Math.min(2, t.sh.getLastRow()));
      cleared.push(t.name);
    });
    // 4. what was learned from the old entries
    const keep = readSettings_().mirror;
    writeSettings_(user, FRESH_SETTINGS_.map(function (k) { return [k, k === 'imports' ? [] : {}]; })
      .concat([['mirror', Object.assign({}, keep, { lastSync: '', lastResult: '', lastError: '' })]]));
    releaseSync_();
    audit_(user, 'delete', 'All entries', '', 'Start fresh — backup: ' + backups.join(' + ') + ' · cleared: ' + cleared.join(', '));
    return { backups: backups, counts: counts, cleared: cleared };
  } finally { lock.releaseLock(); }
}

// An expense line read from an employee's sheet tab that is a copy of an entry made in the dashboard:
// the dashboard entry is kept, this copy is removed and not read again (the sheet itself is not changed).
function ignoreTabLine_(user, id) {
  needRole_(user, WRITE_ROLES);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const link = readTable_('DayBookLinks').filter(function (l) { return l.recordId === id && /^XS-/.test(l.id); })[0];
    if (!link) throw err_('This expense is not read from a sheet tab');
    const ign = settingJson_('tabIgnore', {});
    ign[link.id] = { by: user.email, at: new Date().toISOString(), amount: link.amount, date: link.date, note: String(link.summary || '').slice(0, 80) };
    writeSettings_(user, [['tabIgnore', ign]]);
    revertLink_(user, link);
    removeIdsRaw_('DayBookLinks', [link.id]);
    audit_(user, 'delete', 'EmployeeExpenses', id, 'Sheet-tab copy removed — the dashboard entry is kept');
    return {};
  } finally { lock.releaseLock(); }
}

// Admin / accountant moved a Day Book payment or advance to another salary month.
function setMonthOverride_(user, ref, month) {
  const all = settingJson_('monthOverrides', {});
  if (month) all[ref] = month; else delete all[ref];
  writeSettings_(user, [['monthOverrides', all]]);
}
function setPayMonth_(user, ref, month) {
  needRole_(user, WRITE_ROLES);
  if (!/^DB-[\w-]+$/.test(String(ref || ''))) throw err_('Invalid line');
  if (month && !/^\d{4}-\d{2}$/.test(month)) throw err_('Invalid month');
  setMonthOverride_(user, ref, month || '');
  audit_(user, 'update', 'Day Book', ref, month ? 'Salary month set to ' + month : 'Salary month back to automatic');
  return { result: syncDayBook_(user) };
}
function applyMonthOverride_(c, month) {
  if (!month) return c;
  if (c.parts) c.parts.forEach(function (p) { if (p.kind === 'salary' || p.kind === 'advance') p.salaryMonth = month; });
  if (c.kind === 'salary' || c.kind === 'advance' || c.kind === 'expense' || c.kind === 'exppay') c.salaryMonth = month;
  return c;
}

// A sync marks itself running for up to 6 minutes (Google's limit per run).
function claimSync_() {
  const lk = LockService.getScriptLock();
  lk.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties();
    const at = Number(props.getProperty('SYNC_RUNNING') || 0);
    if (at && Date.now() - at < 6 * 60000) return false;
    props.setProperty('SYNC_RUNNING', String(Date.now()));
    return true;
  } finally { lk.releaseLock(); }
}
function releaseSync_() {
  try { PropertiesService.getScriptProperties().deleteProperty('SYNC_RUNNING'); } catch (e) { /* ignore */ }
}

/** Time trigger target (every 15 minutes). */
function autoSyncDayBook() {
  const cfg = readSettings_().mirror;
  if (cfg.readEnabled) syncDayBook_();
}

// ---------------------------------------------------------------------------
// Bank statement check. The browser reads the bank's PDF statement; here each
// bank line is matched with the Day Book (same amount, same direction, date
// within 4 days). Lines the Day Book does not have can be added to it, and the
// normal Day Book sync then sorts them into clients, office, salary...
// ---------------------------------------------------------------------------
function bankLines_(lines) {
  return (lines || []).slice(0, 2000).map(function (l) {
    l = l || {};
    const date = String(l.date || '').slice(0, 10);
    return {
      date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
      dr: Math.round((Number(l.dr) || 0) * 100) / 100, cr: Math.round((Number(l.cr) || 0) * 100) / 100,
      text: String(l.text || '').slice(0, 300), remark: String(l.remark || '').slice(0, 200),
    };
  });
}

// One Day Book line per bank line. Best first: same amount and a shared name
// on the same day, then the same day, then up to 4 days apart.
function matchBank_(bank, book) {
  const used = {};
  const out = bank.map(function () { return null; });
  const t = function (x) { return new Date(x + 'T00:00:00').getTime(); };
  const words = function (x) { return String(x).toLowerCase().split(/[^a-z]+/).filter(function (w) { return w.length >= 4 && ['being', 'payment', 'received', 'from', 'upiout', 'bank', 'neft', 'rtgs', 'imps', 'site', 'advance', 'salary'].indexOf(w) < 0; }); };
  const passes = [{ days: 0, name: true }, { days: 0, name: false }, { days: 4, name: true }, { days: 4, name: false }];
  passes.forEach(function (ps) {
    bank.forEach(function (b, i) {
      if (out[i] || !b.date) return;
      const bw = words(b.text + ' ' + (b.remark || ''));
      let best = -1, gap = 1e15;
      book.forEach(function (d, k) {
        if (used[k]) return;
        const same = b.dr ? Math.abs(d.dr - b.dr) < 0.01 && !d.cr : Math.abs(d.cr - b.cr) < 0.01 && !d.dr;
        if (!same) return;
        const g = Math.abs(t(d.date) - t(b.date));
        if (g > ps.days * 86400000) return;
        if (ps.name) { const dw = words(d.narration + ' ' + d.remarks); if (!bw.some(function (w) { return dw.indexOf(w) >= 0; })) return; }
        if (g < gap) { gap = g; best = k; }
      });
      if (best >= 0) { used[best] = true; out[i] = book[best]; }
    });
  });
  return out;
}

// Who a bank line is for: the UPI id (+ its note) or the NEFT name. Learned from
// Day Book lines already matched, and from remarks typed on the Bank check page.
function payeeKeys_(text) {
  const t = String(text);
  // a PDF can break a line inside a word ("t ile la"): UPI ids and notes are read without spaces
  const upi = t.replace(/\s+/g, '').match(/^UPI(?:OUT|\s*IN)\/\d+\/([^/@]+)@[^/]*\/([^/]*)/i);
  if (upi) return [upi[1].toLowerCase() + '|' + upi[2].trim().toLowerCase(), upi[1].toLowerCase()];
  const nft = t.match(/^(?:NFT|RTG|RTGS|NEFT)\/[A-Z0-9]+[ /]([A-Za-z .]+?)(?:\s+[A-Z]{4}0|\/|$)/i);
  if (nft) return [nft[1].trim().toLowerCase()];
  return [];
}
function learnedRemark_(learned, text) {
  const k = payeeKeys_(text).filter(function (x) { return learned[x]; })[0];
  return k ? learned[k] : '';
}

// Bank-style text (UPI handle, NEFT name) → words the sorting rules understand.
// Employees and members by mobile number (last 10 digits), for UPI ids like 9625446517@ybl.
function phoneBook_() {
  const book = {};
  const add = function (phone, name) { String(phone || '').split(/[,/;]| & /).forEach(function (p) { const d = p.replace(/\D/g, '').slice(-10); if (d.length === 10 && name) book[d] = name; }); };
  readTable_('Employees').forEach(function (e) { add(e.phone, e.name); });
  const users = readTable_('Users');
  users.forEach(function (u) { const e = linkedEmployee_(u, null, users); add(u.phone, e ? e.name : u.name); });
  return book;
}

function bankNarration_(b, phones) {
  const t = b.text;
  const upi = t.match(/^UPI(OUT|\s*IN)\/\d+\/([^/]+)\/([^/]*)/i);
  const nft = t.match(/^(?:NFT|RTG|RTGS|NEFT)\/[A-Z0-9]+[ /]([A-Za-z .]+?)(?:\s+[A-Z]{4}0|\/|$)/i);
  let who = '';
  const digits = upi ? upi[2].replace(/\s+/g, '').split('@')[0].replace(/\D/g, '').slice(0, 10) : '';
  if (upi && phones && digits.length === 10 && phones[digits]) who = phones[digits] + ' ' + upi[3];
  else if (upi) who = (upi[2].split('@')[0] + ' ' + upi[3]).replace(/[-_.]+/g, ' ');
  else if (nft) who = nft[1];
  const mode = /^UPI/i.test(t) ? 'UPI' : /^NFT|^NEFT/i.test(t) ? 'NEFT' : /^RTG/i.test(t) ? 'RTGS' : /IMPS/i.test(t) ? 'IMPS' : /^CHRG/i.test(t) ? 'Bank charge' : 'Bank';
  return 'Being ' + (b.cr ? 'Received From ' : 'Payment to ') + mode + ' ' + (who.trim() || t);
}

// The Day Book line names an employee, but the bank paid someone else (another UPI number / NEFT name).
function payeeMismatch_(b, h, phones) {
  const text = (String(h.narration || '') + ' ' + String(h.remarks || '')).toLowerCase();
  const emps = readTable_('Employees').filter(function (e) {
    const f = String(e.name || '').trim().split(/\s+/)[0].toLowerCase();
    return f.length >= 3 && new RegExp('\\b' + f + '\\b').test(text);
  });
  if (emps.length !== 1) return '';
  const e = emps[0];
  const first = String(e.name).trim().split(/\s+/)[0].toLowerCase();
  const upi = String(b.text).match(/^UPI(?:OUT|\s*IN)\/\d+\/([^/]+)\/([^/]*)/i);
  if (upi) {
    if (String(upi[2] || '').toLowerCase().indexOf(first.slice(0, 4)) >= 0) return ''; // paid to a shop "for Saban" — the note names him
    const digits = upi[1].replace(/\s+/g, '').split('@')[0].replace(/\D/g, '').slice(0, 10);
    const mine = String(e.phone || '').replace(/\D/g, '').slice(-10);
    if (digits.length === 10) {
      if (phones[digits] && phones[digits].toLowerCase().indexOf(first) < 0) return 'Day Book says ' + e.name + ', but the bank paid ' + phones[digits] + ' (' + digits + ')';
      if (!phones[digits] && mine.length === 10 && mine !== digits) return 'Day Book says ' + e.name + ', but the bank paid UPI ' + upi[1] + (upi[2] ? ' (“' + upi[2].trim() + '”)' : '') + ' — not ' + e.name + '’s number';
    } else if (upi[1].toLowerCase().indexOf(first) < 0 && mine.length === 10 && upi[1].replace(/\D/g, '').indexOf(mine) < 0 && /^[a-z]/i.test(upi[1])) {
      return 'Day Book says ' + e.name + ', but the bank paid UPI ' + upi[1] + (upi[2] ? ' (“' + upi[2].trim() + '”)' : '');
    }
    return '';
  }
  const nft = String(b.text).match(/^(?:NFT|RTG|RTGS|NEFT)\/[A-Z0-9]+[ /]([A-Za-z .]+?)(?:\s+[A-Z]{4}0|\/|$)/i);
  if (nft && nft[1].trim().length > 3 && nft[1].toLowerCase().indexOf(first) < 0) return 'Day Book says ' + e.name + ', but the bank paid ' + nft[1].trim();
  return '';
}

function bankCheck_(lines) {
  const bank = bankLines_(lines);
  if (!bank.some(function (b) { return b.date && (b.dr || b.cr); })) throw err_('No bank lines found in the file');
  const cfg = readSettings_().mirror;
  const m = mirrorSheet_(cfg, true);
  const book = m.sh ? readDayBookLines_(m) : [];
  const hits = matchBank_(bank, book);
  const rules = dayBookRules_();
  // learn who each UPI id / NEFT name is from the lines the Day Book already has
  const learned = settingJson_('bankPayees', {});
  let learnt = 0;
  const phones = phoneBook_();
  const mismatch = bank.map(function (b, i) { return hits[i] ? payeeMismatch_(b, hits[i], phones) : ''; });
  bank.forEach(function (b, i) {
    const h = hits[i];
    if (h && mismatch[i]) { // forget what was learned from that wrong line
      const said = String(h.remarks || h.narration).slice(0, 120);
      payeeKeys_(b.text).forEach(function (k) { if (learned[k] === said) { delete learned[k]; learnt++; } });
    }
    if (!h || !(h.remarks || h.narration) || mismatch[i]) return; // never learn from a line that names the wrong person
    payeeKeys_(b.text).forEach(function (k) { if (!learned[k]) { learned[k] = String(h.remarks || h.narration).slice(0, 120); learnt++; } });
  });
  if (learnt) writeSettings_({ email: 'bank-check' }, [['bankPayees', learned]]);
  return bank.map(function (b, i) {
    const h = hits[i];
    const narration = bankNarration_(b, phones);
    const remark = h ? '' : b.remark || learnedRemark_(learned, b.text) || (/^CHRG/i.test(b.text) ? 'Bank charges' : '');
    const c = h ? null : classifyLine_({ date: b.date, dr: b.dr, cr: b.cr, narration: narration, remarks: remark }, rules);
    return {
      date: b.date, dr: b.dr, cr: b.cr, text: b.text, narration: narration, remark: remark,
      found: h ? { row: h.row, date: h.date, narration: h.narration, remarks: h.remarks, mismatch: mismatch[i] } : null,
      goesTo: c ? { kind: c.kind, target: c.client || c.employee || c.category || c.why || '' } : null,
    };
  });
}

function bankAdd_(user, lines) {
  needRole_(user, WRITE_ROLES);
  const bank = bankLines_(lines);
  if (!bank.some(function (b, i) { return lines[i] && lines[i].add !== false; })) throw err_('Nothing to add');
  const cfg = readSettings_().mirror;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const m = mirrorSheet_(cfg, true);
    if (!m.sh) throw err_('No "' + cfg.tab + '" tab found');
    const hits = matchBank_(bank, readDayBookLines_(m)); // never add a line twice
    const rows = [];
    const learned = settingJson_('bankPayees', {});
    const phones = phoneBook_();
    bank.forEach(function (b, i) {
      if (hits[i] || !lines[i] || lines[i].add === false) return;
      if (b.remark) payeeKeys_(b.text).forEach(function (k) { learned[k] = b.remark; });
      if (!b.date || !(b.dr || b.cr)) return;
      const p = b.date.split('-').map(Number);
      const remark = b.remark || (/^CHRG/i.test(b.text) ? 'Bank charges' : 'From bank statement');
      rows.push([new Date(p[0], p[1] - 1, p[2]), b.dr || '', b.cr || '', bankNarration_(b, phones) + ' (' + b.text.slice(0, 80) + ')', remark]);
    });
    if (!rows.length) return { added: 0 };
    const sh = m.sh;
    const vals = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 5).getValues();
    let last = vals.length;
    while (last > 1 && vals[last - 1].every(function (x) { return x === '' || x === null; })) last--;
    const start = last + 1;
    if (start + rows.length - 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 20);
    sh.getRange(start, 1, rows.length, 5).setValues(rows);
    writeSettings_(user, [['bankPayees', learned]]);
    audit_(user, 'create', 'Day Book', '', rows.length + ' lines added from the bank statement');
    return { added: rows.length };
  } finally {
    lock.releaseLock();
  }
}

/** Run from the editor to sync now and see the result (or the error) in the Execution log. */
function runSyncNow() {
  const t = Date.now();
  try {
    let r = syncDayBook_();
    Logger.log('OK: ' + r.summary + ' | time: ' + r.timing);
    for (let i = 0; r.more && i < 5; i++) { r = syncDayBook_(); Logger.log('OK (next part): ' + r.summary + ' | time: ' + r.timing); }
  } catch (e) { Logger.log('SYNC FAILED after ' + Math.round((Date.now() - t) / 1000) + 's: ' + (e && e.stack || e)); }
}

/** Run once from the editor to read the Day Book automatically every 15 minutes. */
// Called on load by Admin/Accountant: the Day Book is then read by Google's own
// timer every 15 minutes, not by the browser. Checked at most every 6 hours.
function ensureAutoSync_() {
  const cache = CacheService.getScriptCache();
  if (cache.get('AUTO_SYNC_OK')) return true;
  try {
    const has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'autoSyncDayBook'; });
    if (!has) ScriptApp.newTrigger('autoSyncDayBook').timeBased().everyMinutes(15).create();
    cache.put('AUTO_SYNC_OK', '1', 21600);
    return true;
  } catch (e) {
    return false; // timer permission not given yet: the browser keeps syncing
  }
}

function enableAutoSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'autoSyncDayBook') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('autoSyncDayBook').timeBased().everyMinutes(15).create();
  Logger.log('Auto sync is on: the Day Book is read every 15 minutes.');
}

// ---------------------------------------------------------------------------
// Notifications (email via the script owner's Gmail). Each event can be turned
// off in Settings → Notifications. Failures never block the action.
// ---------------------------------------------------------------------------
function esc_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}
function inr_(n) {
  return '₹' + (Number(n) || 0).toLocaleString('en-IN');
}

function notify_(event, to, subject, html) {
  try {
    const n = readSettings_().notifications;
    if (!n.email || !n.events[event]) return;
    const list = (to || []).map(function (x) { return String(x || '').trim().toLowerCase(); })
      .filter(function (x, i, arr) { return /@/.test(x) && arr.indexOf(x) === i; });
    if (!list.length) return;
    const company = readSettings_().company.name || 'Urbane Living';
    MailApp.sendEmail({
      to: list.join(','), subject: company + ' · ' + subject, name: company,
      htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:560px">' + html +
        '<p style="color:#888;font-size:12px;margin-top:24px">This is an automatic message from the ' + esc_(company) + ' dashboard.</p></div>',
    });
    audit_({ email: 'system' }, 'email', event, '', subject + ' → ' + list.join(', '));
  } catch (e) {
    audit_({ email: 'system' }, 'email failed', event, '', String(e && e.message || e).slice(0, 200));
  }
}

// Where to email an employee: their own login, else the email on their
// employee record — but never an address that is another person's login.
function employeeEmail_(employeeId) {
  const e = readTable_('Employees').filter(function (x) { return x.id === employeeId; })[0];
  if (!e) return '';
  const u = memberOfEmployee_(employeeId);
  if (u) return u.email;
  const em = String(e.email || '').trim().toLowerCase();
  if (!em) return '';
  const owner = readTable_('Users').filter(function (x) { return String(x.email).toLowerCase() === em; })[0];
  if (owner && !sameFirstName_(owner.name, e.name)) {
    audit_({ email: 'system' }, 'email blocked', 'Employees', e.id, 'Email on ' + e.name + ' belongs to ' + owner.name + ' — not sent');
    return '';
  }
  return em;
}

function employeeName_(employeeId) {
  const e = readTable_('Employees').filter(function (x) { return x.id === employeeId; })[0];
  return e ? e.name : '';
}

// Records about one employee are emailed to that employee only (never to others).
function notifyRecord_(table, r, updated) {
  const upd = updated ? ' (updated)' : '';
  if (table === 'EmployeeExpenses') {
    notify_('expense', [employeeEmail_(r.employeeId)], 'Expense ' + (updated ? 'updated' : 'added') + ' · ' + employeeName_(r.employeeId) + ' · ' + inr_(r.amount),
      '<p>Hello ' + esc_(employeeName_(r.employeeId)) + ',</p><p>Your expense of <b>' + inr_(r.amount) + '</b> on ' + esc_(r.date) + ' (' + esc_(r.expenseType) + (r.fromTo ? ' — ' + esc_(r.fromTo) : '') + ') has been ' + (updated ? 'updated' : 'recorded') +
      '. It will be added to your salary for <b>' + esc_(r.salaryMonth) + '</b>.</p>');
    return;
  }
  if (table === 'SalaryPayments') {
    notify_('salaryPaid', [employeeEmail_(r.employeeId)], 'Salary paid' + upd + ' · ' + employeeName_(r.employeeId) + ' · ' + r.salaryMonth,
      '<p>Hello ' + esc_(employeeName_(r.employeeId)) + ',</p><p>Your salary for <b>' + esc_(r.salaryMonth) + '</b> has been paid: <b>' + inr_(r.paidAmount) + '</b> on ' + esc_(r.paidDate) + (r.mode ? ' by ' + esc_(r.mode) : '') + '.</p>' +
      '<p>Base ' + inr_(r.baseSalary) + ' + expenses ' + inr_(r.expenses) + ' − advances ' + inr_(r.advances) + (Number(r.deduction) ? ' − deduction ' + inr_(r.deduction) : '') + (Number(r.bonus) ? ' + bonus ' + inr_(r.bonus) : '') + '.</p>');
  } else if (table === 'SalaryAdvances') {
    notify_('advance', [employeeEmail_(r.employeeId)], 'Advance recorded' + upd + ' · ' + employeeName_(r.employeeId) + ' · ' + inr_(r.amount),
      '<p>Hello ' + esc_(employeeName_(r.employeeId)) + ',</p><p>An advance of <b>' + inr_(r.amount) + '</b> given on ' + esc_(r.date) + ' has been recorded. It will be deducted from your salary for <b>' + esc_(r.salaryMonth) + '</b>.</p>');
  } else if (table === 'ClientPayments') {
    const c = readTable_('Clients').filter(function (x) { return x.id === r.clientId; })[0] || {};
    notify_('clientPayment', managers_(), 'Payment received · ' + inr_(r.amount) + ' · ' + (c.name || ''),
      '<p><b>' + inr_(r.amount) + '</b> received from <b>' + esc_(c.name || '') + '</b> on ' + esc_(r.date) + (r.mode ? ' (' + esc_(r.mode) + ')' : '') + '.</p>');
  }
}

// ---------------------------------------------------------------------------
// Rules & Guides — bilingual guides written by Admins in the app.
// ---------------------------------------------------------------------------
function guidesList_() {
  return readTable_('Guides').map(function (g) {
    let d = {};
    try { d = JSON.parse(g.data || '{}'); } catch (e) { /* ignore */ }
    return { id: g.id, sort: Number(g.sort) || 0, data: d, updatedBy: g.updatedBy, updatedAt: g.updatedAt };
  }).sort(function (a, b) { return a.sort - b.sort; });
}

function guideSave_(user, guide) {
  needRole_(user, ['Admin']);
  guide = guide || {};
  const data = guide.data || {};
  if (!data.title || !(data.title.en || data.title.hi)) throw err_('Give the guide a title');
  const json = JSON.stringify(data);
  if (json.length > 45000) throw err_('This guide is too long — split it into two guides');
  const now = new Date().toISOString();
  const o = { sort: Number(guide.sort) || 0, category: String((data.category && (data.category.en || data.category.hi)) || '').slice(0, 60), title: String(data.title.en || data.title.hi).slice(0, 200), data: json, updatedBy: user.email, updatedAt: now };
  if (guide.id && readTable_('Guides').some(function (g) { return g.id === guide.id; })) {
    patchRow_('Guides', guide.id, o);
    o.id = guide.id;
  } else {
    o.id = newId_('GD');
    o.createdBy = user.email;
    o.createdAt = now;
    if (!guide.sort) o.sort = readTable_('Guides').length + 1;
    appendObj_('Guides', o);
  }
  audit_(user, guide.id ? 'update' : 'create', 'Guides', o.id, o.title);
  return { guides: guidesList_() };
}

function guideDelete_(user, id) {
  needRole_(user, ['Admin']);
  const sh = sheet_('Guides');
  const values = sh.getDataRange().getValues();
  const idCol = values[0].map(String).indexOf('id');
  for (let i = values.length - 1; i >= 1; i--) if (String(values[i][idCol]) === id) { sh.deleteRow(i + 1); break; }
  audit_(user, 'delete', 'Guides', id, '');
  return { guides: guidesList_() };
}

// ---------------------------------------------------------------------------
// Leave requests. Approvers come from Settings: scope "all" approves anyone,
// scope "sales" only people whose designation mentions Sales.
// ---------------------------------------------------------------------------
const LEAVE_TYPES = ['Casual leave', 'Sick leave', 'Half day', 'Work from site', 'Other'];

// Final approval of designs and estimates: Admins and the people in the
// approvers list (Settings → Notifications), e.g. the VP Sales.
function isApprover_(user) {
  if (user.role === 'Admin') return true;
  const me = String(user.email).toLowerCase();
  return readSettings_().leaveApprovers.some(function (a) { return a.email === me; });
}
function approverEmails_(except) {
  const ex = String(except || '').toLowerCase();
  const list = readTable_('Users').filter(function (u) { return u.status === 'Active' && u.role === 'Admin'; }).map(function (u) { return String(u.email).toLowerCase(); })
    .concat(readSettings_().leaveApprovers.map(function (a) { return a.email; }));
  return list.filter(function (x, i) { return x && x !== ex && list.indexOf(x) === i; });
}
const APPROVAL_KINDS = ['Approved design', 'Estimate'];

// Every active Admin (the owners) — used where no list is set in Settings.
function adminEmails_(except) {
  const ex = String(except || '').toLowerCase();
  return readTable_('Users').filter(function (u) { return u.status === 'Active' && u.role === 'Admin'; })
    .map(function (u) { return String(u.email).toLowerCase(); }).filter(function (x) { return x && x !== ex; });
}
function managers_() {
  const m = readSettings_().notifications.managers || [];
  return m.length ? m : adminEmails_();
}

function canApproveLeave_(user, req) {
  if (String(req.email).toLowerCase() === String(user.email).toLowerCase()) return false;
  if (user.role === 'Admin') return true; // Admins approve every request
  const me = String(user.email).toLowerCase();
  return readSettings_().leaveApprovers.some(function (a) {
    return a.email === me && (a.scope === 'all' || /sales/i.test(String(req.designation || '')));
  });
}

function leaveDays_(from, to, type) {
  if (type === 'Half day') return 0.5;
  let n = 0;
  const d = new Date(from + 'T00:00:00');
  const end = new Date(to + 'T00:00:00');
  while (d <= end && n < 400) {
    if (d.getDay() !== 0) n++;
    d.setDate(d.getDate() + 1);
  }
  return n;
}

function leaveList_(user) {
  const me = String(user.email).toLowerCase();
  return readTable_('LeaveRequests').filter(function (r) {
    return user.role === 'Admin' || String(r.email).toLowerCase() === me || canApproveLeave_(user, r);
  }).map(function (r) { r.canDecide = r.status === 'Pending' && canApproveLeave_(user, r); return r; });
}

function leaveSubmit_(user, rec) {
  rec = rec || {};
  const type = LEAVE_TYPES.indexOf(rec.type) >= 0 ? rec.type : 'Other';
  const from = String(rec.fromDate || '');
  const to = type === 'Half day' ? from : String(rec.toDate || rec.fromDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) throw err_('Choose valid dates');
  const reason = String(rec.reason || '').trim().slice(0, 500);
  if (!reason) throw err_('Write a reason');
  const now = new Date().toISOString();
  const o = {
    id: newId_('LV'), email: user.email, name: user.name, designation: user.designation || '', type: type, fromDate: from, toDate: to,
    days: leaveDays_(from, to, type), reason: reason, status: 'Pending', decidedBy: '', decidedAt: '', decisionNote: '',
    createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now,
  };
  appendObj_('LeaveRequests', o);
  audit_(user, 'create', 'LeaveRequests', o.id, type + ' ' + from + ' → ' + to);
  const approvers = readSettings_().leaveApprovers.filter(function (a) { return a.email !== String(user.email).toLowerCase() && (a.scope === 'all' || /sales/i.test(o.designation)); }).map(function (a) { return a.email; })
    .concat(adminEmails_(user.email)).filter(function (x, i, arr) { return arr.indexOf(x) === i; });
  notify_('leaveRequest', approvers, 'Leave request · ' + user.name + ' · ' + from + (to !== from ? ' to ' + to : ''),
    '<p><b>' + esc_(user.name) + '</b> (' + esc_(o.designation) + ') has asked for <b>' + esc_(type) + '</b>: ' + from + (to !== from ? ' to ' + to : '') + ' (' + o.days + ' day' + (o.days === 1 ? '' : 's') + ').</p>' +
    '<p>Reason: ' + esc_(reason) + '</p><p>Open the dashboard → Attendance → Leave to approve or reject.</p>');
  return { leaves: leaveList_(user) };
}

function leaveDecide_(user, id, decision, note) {
  if (['Approved', 'Rejected'].indexOf(decision) < 0) throw err_('Invalid decision');
  const r = readTable_('LeaveRequests').filter(function (x) { return x.id === id; })[0];
  if (!r) throw err_('Request not found');
  if (r.status !== 'Pending') throw err_('This request was already ' + r.status.toLowerCase());
  if (!canApproveLeave_(user, r)) throw err_('You cannot decide this request', 'FORBIDDEN');
  const now = new Date().toISOString();
  patchRow_('LeaveRequests', id, { status: decision, decidedBy: user.email, decidedAt: now, decisionNote: String(note || '').slice(0, 300), updatedBy: user.email, updatedAt: now });
  if (decision === 'Approved') {
    const d = new Date(r.fromDate + 'T00:00:00');
    const end = new Date(r.toDate + 'T00:00:00');
    const att = readTable_('Attendance');
    while (d <= end) {
      const ds = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
      if (d.getDay() !== 0) {
        const status = r.type === 'Half day' ? 'Half Day' : 'Leave';
        const row = att.filter(function (a) { return a.date === ds && String(a.email).toLowerCase() === String(r.email).toLowerCase(); })[0];
        const notes = r.type + ' approved by ' + user.name;
        if (row) { if (r.type !== 'Half day') patchRow_('Attendance', row.id, { status: status, notes: notes, updatedBy: user.email, updatedAt: now }); }
        else appendObj_('Attendance', { id: newId_('AT'), date: ds, email: r.email, name: r.name, checkIn: '', checkOut: '', ip: '', method: 'Leave', status: status, notes: notes, createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now });
      }
      d.setDate(d.getDate() + 1);
    }
  }
  audit_(user, decision.toLowerCase(), 'LeaveRequests', id, r.name + ' ' + r.fromDate + ' → ' + r.toDate);
  notify_('leaveDecision', [r.email], 'Leave ' + decision.toLowerCase() + ' · ' + r.fromDate + (r.toDate !== r.fromDate ? ' to ' + r.toDate : ''),
    '<p>Hi ' + esc_(r.name) + ',</p><p>Your <b>' + esc_(r.type) + '</b> request for ' + r.fromDate + (r.toDate !== r.fromDate ? ' to ' + r.toDate : '') + ' was <b>' + decision.toLowerCase() + '</b> by ' + esc_(user.name) + '.</p>' +
    (note ? '<p>Note: ' + esc_(note) + '</p>' : ''));
  return { leaves: leaveList_(user) };
}

function leaveCancel_(user, id) {
  const r = readTable_('LeaveRequests').filter(function (x) { return x.id === id; })[0];
  if (!r || String(r.email).toLowerCase() !== String(user.email).toLowerCase()) throw err_('Request not found');
  if (r.status !== 'Pending') throw err_('Only pending requests can be cancelled');
  patchRow_('LeaveRequests', id, { status: 'Cancelled', updatedBy: user.email, updatedAt: new Date().toISOString() });
  return { leaves: leaveList_(user) };
}

/** Run once from the editor after updating, so the script may send emails. */
function authorizeEmail() {
  Logger.log('Email quota left today: ' + MailApp.getRemainingDailyQuota());
}

// ---------------------------------------------------------------------------
// Attendance — marked only from the office network (IP prefix) or, if
// enabled, from within the office geofence. Times are India time.
// ---------------------------------------------------------------------------
function v6Groups_(ip) {
  if (ip.indexOf(':') < 0) return null;
  const parts = ip.split('::');
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
  const fill = [];
  if (parts.length > 1) for (let k = 0; k < 8 - head.length - tail.length; k++) fill.push('0');
  return head.concat(fill, tail).map(function (g) { return (g.replace(/^0+/, '') || '0').toLowerCase(); });
}

function officeCheck_(settings, ip, lat, lng) {
  const a = settings.attendance;
  ip = String(ip || '').trim().toLowerCase();
  const ipOk = !!ip && a.ipPrefixes.some(function (p) {
    p = String(p).trim().toLowerCase().replace(/\/\d+$/, '').replace(/[:.]+$/, '');
    if (!p) return false;
    if (p.indexOf(':') >= 0) {
      const ig = v6Groups_(ip);
      const pg = p.split(':').map(function (g) { return g.replace(/^0+/, '') || '0'; });
      return !!ig && pg.every(function (g, k) { return ig[k] === g; });
    }
    return ip === p || ip.indexOf(p + '.') === 0;
  });
  let geoOk = false;
  if (a.geo.enabled && lat !== '' && lat !== undefined && lng !== '' && lng !== undefined && a.geo.lat !== '') {
    const R = 6371000;
    const toRad = function (d) { return d * Math.PI / 180; };
    const dLat = toRad(Number(lat) - a.geo.lat);
    const dLng = toRad(Number(lng) - a.geo.lng);
    const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(a.geo.lat)) * Math.cos(toRad(Number(lat))) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    geoOk = 2 * R * Math.asin(Math.sqrt(h)) <= a.geo.radius;
  }
  return ipOk ? 'Office IP' : geoOk ? 'Office location' : '';
}

function attendanceToday_(user) {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  return readTable_('Attendance').filter(function (r) { return r.date === today && r.email.toLowerCase() === user.email.toLowerCase(); })[0] || null;
}

// The office internet's IPv6 address changes from time to time. An Admin in the
// office adds the current one with one click (IPv6 by its first 4 groups, IPv4 exact).
function attendanceAddNetwork_(user, ips) {
  needRole_(user, ['Admin']);
  const add = (ips || []).map(function (ip) {
    ip = String(ip || '').trim().toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
    const g = v6Groups_(ip);
    return g ? g.slice(0, 4).join(':') : '';
  }).filter(String);
  if (!add.length) throw err_('Could not read your network address');
  const a = readSettings_().attendance;
  const list = a.ipPrefixes.slice();
  add.forEach(function (x) { if (list.indexOf(x) < 0) list.push(x); });
  const cfg = Object.assign({}, a, { ipPrefixes: list.slice(-30) });
  writeSettings_(user, [['attendance', cfg]]);
  audit_(user, 'update', 'Settings', 'attendance', 'Office network added: ' + add.join(', '));
  return { attendance: readSettings_().attendance };
}

// Where people work from when they are not on the office network.
const WORK_PLACES = ['Office', 'Site visit', 'Client meeting', 'Work from home', 'Other'];

function attendanceMark_(user, req) {
  const settings = readSettings_();
  // On the office network → "Office IP". Anywhere else the person says where
  // they are working from; the IP address never blocks attendance.
  let method = officeCheck_(settings, req.ip, req.lat, req.lng);
  let note = '';
  if (!method) {
    const place = WORK_PLACES.indexOf(req.place) >= 0 ? req.place : '';
    const already = readTable_('Attendance').some(function (r) { return r.date === Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd') && r.email.toLowerCase() === user.email.toLowerCase(); });
    if (!place && !already) throw err_('Where are you working from today?', 'NEED_PLACE');
    method = place === 'Office' ? 'Office (network not recognised)' : place || 'Outside office';
    note = String(req.note || '').trim().slice(0, 200);
    if (req.lat !== '' && req.lat !== undefined && req.lng !== '' && req.lng !== undefined) note = (note ? note + ' · ' : '') + 'Location ' + Number(req.lat).toFixed(5) + ',' + Number(req.lng).toFixed(5);
  }
  const now = new Date();
  const date = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  const time = Utilities.formatDate(now, TZ, 'HH:mm');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const row = readTable_('Attendance').filter(function (r) { return r.date === date && r.email.toLowerCase() === user.email.toLowerCase(); })[0];
    if (!row) {
      const o = {
        id: newId_('AT'), date: date, email: user.email, name: user.name, checkIn: time, checkOut: '', ip: String(req.ip || '').slice(0, 60), method: method,
        status: time > settings.attendance.startTime ? 'Late' : 'Present', notes: note,
        createdBy: user.email, createdAt: now.toISOString(), updatedBy: user.email, updatedAt: now.toISOString(),
      };
      appendObj_('Attendance', o);
      if (o.status === 'Late') {
        notify_('late', [user.email], 'Late check-in reminder · ' + time,
          '<p>Hi ' + esc_(user.name) + ',</p><p>Your attendance today (' + date + ') was marked at <b>' + time + '</b>, after the office start time of <b>' + settings.attendance.startTime + '</b>.</p><p>Please try to reach the office on time.</p>');
      }
      audit_(user, 'attendance', 'Attendance', o.id, 'Check-in ' + time + ' via ' + method);
      return { record: o, action: 'in' };
    }
    if (req.kind === 'in') return { record: row, action: 'already' };
    patchRow_('Attendance', row.id, { checkOut: time, updatedBy: user.email, updatedAt: now.toISOString() });
    row.checkOut = time;
    return { record: row, action: 'out' };
  } finally {
    lock.releaseLock();
  }
}

function attendanceList_(user, from, to) {
  const all = user.role === 'Admin';
  return readTable_('Attendance').filter(function (r) {
    return (all || r.email.toLowerCase() === user.email.toLowerCase()) && (!from || r.date >= from) && (!to || r.date <= to);
  });
}

function attendanceSave_(user, rec) {
  needRole_(user, ['Admin']);
  rec = rec || {};
  const statuses = ['Present', 'Late', 'Half Day', 'Leave', 'Absent', 'Holiday'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.date || '')) throw err_('Invalid date');
  if (statuses.indexOf(rec.status) < 0) throw err_('Invalid status');
  const target = readTable_('Users').filter(function (u) { return u.email.toLowerCase() === String(rec.email || '').toLowerCase(); })[0];
  if (!target) throw err_('Member not found');
  const t = function (v) { v = String(v || '').trim(); if (v && !/^\d{2}:\d{2}$/.test(v)) throw err_('Time must be HH:MM'); return v; };
  const patch = { status: rec.status, checkIn: t(rec.checkIn), checkOut: t(rec.checkOut), notes: String(rec.notes || '').slice(0, 300), updatedBy: user.email, updatedAt: new Date().toISOString() };
  const row = readTable_('Attendance').filter(function (r) { return r.date === rec.date && r.email.toLowerCase() === target.email.toLowerCase(); })[0];
  if (row) patchRow_('Attendance', row.id, patch);
  else appendObj_('Attendance', Object.assign({ id: newId_('AT'), date: rec.date, email: target.email, name: target.name, ip: '', method: 'Manual (Admin)', createdBy: user.email, createdAt: new Date().toISOString() }, patch));
  audit_(user, 'attendance', 'Attendance', target.email, rec.date + ' ' + rec.status);
  return {};
}

// ---------------------------------------------------------------------------
// Bulk import (Settings → Import data). Every imported row carries the batch
// tag in its notes so the whole batch can be undone.
// ---------------------------------------------------------------------------
const IMPORT_TABLES = ['ClientWork', 'ClientPayments', 'OfficeExpenses', 'SalaryAdvances', 'SalaryPayments', 'MoneyIn', 'MoneyOut', 'ExpensePayments'];

function tagOf_(tag) { return '[import:' + tag + ']'; }

function appendRows_(table, objs) {
  if (!objs.length) return;
  const sh = sheet_(table);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const types = types_(table);
  const start = sh.getLastRow() + 1;
  const need = start + objs.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 50);
  const formats = headers.map(function (k) { return types[k] ? numberFormat_(types[k]) : 'General'; });
  const range = sh.getRange(start, 1, objs.length, headers.length);
  range.setNumberFormats(objs.map(function () { return formats; }));
  range.setValues(objs.map(function (o) { return headers.map(function (k) { return toCell_(o[k], types[k]); }); }));
}

function importBatch_(user, data) {
  needRole_(user, ['Admin']);
  if (!data || data.format !== 'account-master-import' || !data.tag) throw err_('This is not an Account Master import file');
  const tag = String(data.tag).replace(/[^\w.-]/g, '').slice(0, 40);
  const mark = tagOf_(tag);
  const settings = readSettings_();
  if (settings.imports.some(function (i) { return i.tag === tag && !i.undone; })) throw err_('This file was already imported. Undo it first to import again.');

  // Dropdown lists the imported rows use
  const lists = {};
  Object.keys(data.lists || {}).forEach(function (k) {
    if (!(k in DEFAULT_SETTINGS.lists)) return;
    const cur = settings.lists[k].slice();
    (data.lists[k] || []).forEach(function (v) { if (cur.indexOf(v) < 0) cur.push(v); });
    lists[k] = cur;
  });
  if (Object.keys(lists).length) writeSettings_(user, Object.keys(lists).map(function (k) { return ['list.' + k, lists[k]]; }));

  // Employees: update existing ones (matched by name), create the rest (tagged)
  const known = {};
  readTable_('Employees').forEach(function (e) { known[String(e.name).trim().toLowerCase()] = true; });
  importEmployees_(user, (data.employees || []).map(function (e) {
    const o = Object.assign({}, e);
    if (known[String(o.name || '').trim().toLowerCase()]) delete o.notes;
    else o.notes = (o.notes ? o.notes + ' ' : '') + mark;
    return o;
  }), '');
  const empId = {};
  readTable_('Employees').forEach(function (e) { empId[String(e.name).trim().toLowerCase()] = e.id; });

  // Clients: match by name, otherwise create (tagged)
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  const counts = {};
  try {
    const now = new Date().toISOString();
    const meta = { createdBy: user.email, createdAt: now, updatedBy: user.email, updatedAt: now };
    const clients = readTable_('Clients');
    const cliId = {};
    clients.forEach(function (c) { cliId[String(c.name).trim().toLowerCase()] = c.id; });
    const csh = sheet_('Clients');
    const cvals = csh.getDataRange().getValues();
    const chead = cvals[0].map(String);
    const newClients = [];
    (data.clients || []).forEach(function (c) {
      const key = String(c.name || '').trim().toLowerCase();
      if (!key || cliId[key]) return;
      const o = Object.assign(sanitize_('Clients', c), meta);
      o.id = newId_('CL');
      o.clientCode = nextCode_(cvals, chead, 'clientCode', 'UL-C-');
      cvals.push(chead.map(function (h) { return o[h] || ''; }));
      o.notes = (o.notes ? o.notes + ' ' : '') + mark;
      if (!o.status) o.status = 'Ongoing';
      cliId[key] = o.id;
      newClients.push(o);
    });
    appendRows_('Clients', newClients);
    counts.Clients = newClients.length;

    const toBook = [];
    IMPORT_TABLES.forEach(function (table) {
      const existingPays = table === 'SalaryPayments' ? readTable_('SalaryPayments') : [];
      const out = [];
      (data[table] || []).forEach(function (r) {
        const rec = Object.assign({}, r);
        if ('client' in rec) { rec.clientId = cliId[String(rec.client).trim().toLowerCase()] || ''; delete rec.client; }
        if ('employee' in rec) { rec.employeeId = empId[String(rec.employee).trim().toLowerCase()] || ''; delete rec.employee; }
        const o = Object.assign(sanitize_(table, rec), meta);
        // a bank-statement line keeps the statement's time, so same-day entries stay in the statement's order
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(r.at || ''))) { const t = new Date(r.at); if (!isNaN(t)) o.createdAt = t.toISOString(); }
        (SCHEMA[table].required || []).forEach(function (k) {
          if (o[k] === '' || o[k] === undefined) throw err_(table + ': missing ' + k + ' in ' + JSON.stringify(r).slice(0, 120));
        });
        if (table === 'SalaryPayments' && existingPays.some(function (p) { return p.employeeId === o.employeeId && p.salaryMonth === o.salaryMonth; })) return;
        o.id = newId_(SCHEMA[table].prefix);
        o.notes = (o.notes ? o.notes + ' ' : '') + mark;
        out.push(o);
      });
      appendRows_(table, out);
      counts[table] = out.length;
      out.forEach(function (o) { toBook.push([table, o]); });
    });
    // entries from a bank statement: written to the accountant's Day Book too, like entries typed in the dashboard,
    // in the statement's order (date, then time)
    if (data.dayBook) {
      toBook.sort(function (a, b) { const x = String(a[1].date || a[1].paidDate) + a[1].createdAt, y = String(b[1].date || b[1].paidDate) + b[1].createdAt; return x < y ? -1 : x > y ? 1 : 0; })
        .forEach(function (t) { mirror_(t[0], t[1], 'upsert', true); });
    }
  } finally {
    lock.releaseLock();
  }
  counts.Employees = readTable_('Employees').filter(function (e) { return String(e.notes).indexOf(mark) >= 0; }).length;

  const imports = readSettings_().imports.filter(function (i) { return i.tag !== tag; });
  imports.unshift({ tag: tag, source: String(data.source || '').slice(0, 200), at: new Date().toISOString(), by: user.email, counts: counts });
  writeSettings_(user, [['imports', imports.slice(0, 20)]]);
  audit_(user, 'import', 'All', tag, JSON.stringify(counts));
  return { counts: counts };
}

function undoImport_(user, tag, keepEntities) {
  needRole_(user, ['Admin']);
  const mark = tagOf_(String(tag || ''));
  const counts = {};
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    IMPORT_TABLES.concat(keepEntities ? [] : ['Clients', 'Employees']).forEach(function (table) {
      const sh = sheet_(table);
      const values = sh.getDataRange().getValues();
      const n = values[0].map(String).indexOf('notes');
      let removed = 0;
      for (let i = values.length - 1; i >= 1; i--) {
        if (String(values[i][n]).indexOf(mark) >= 0) {
          if (table === 'Clients' || table === 'Employees') {
            const id = values[i][values[0].map(String).indexOf('id')];
            const linked = (CHILDREN[table] || []).some(function (c) {
              return readTable_(c[0]).some(function (r) { return r[c[1]] === id; });
            });
            if (linked) continue;
          }
          sh.deleteRow(i + 1);
          removed++;
          if (MIRROR_TABLES.indexOf(table) >= 0) mirror_(table, { id: String(values[i][values[0].map(String).indexOf('id')]) }, 'delete');
        }
      }
      counts[table] = removed;
    });
  } finally {
    lock.releaseLock();
  }
  const imports = readSettings_().imports.map(function (i) {
    if (i.tag === tag) { i.undone = new Date().toISOString(); i.undoneBy = user.email; }
    return i;
  });
  writeSettings_(user, [['imports', imports]]);
  audit_(user, 'undo import', 'All', tag, JSON.stringify(counts));
  return { counts: counts };
}

// Create/update employees from rows of a linked sheet tab. Matches by email,
// then mobile, then name. Blank cells never overwrite existing values.
function importEmployees_(user, records, source) {
  needRole_(user, WRITE_ROLES);
  records = (records || []).map(function (r) { return sanitize_('Employees', r || {}); }).filter(function (r) { return r.name; });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let created = 0;
  let updated = 0;
  try {
    const sh = sheet_('Employees');
    const values = sh.getDataRange().getValues();
    const headers = values[0].map(String);
    const types = types_('Employees');
    const existing = values.slice(1).map(function (row, i) { return { i: i + 1, o: rowToObj_(headers, row, types) }; })
      .filter(function (x) { return x.o.id; });
    const digits = function (v) { return String(v || '').replace(/\D/g, '').slice(-10); };
    const now = new Date().toISOString();
    let next = values.length + 1;
    const codeVals = values.slice();

    records.forEach(function (r) {
      const email = String(r.email || '').toLowerCase();
      const match = existing.filter(function (x) {
        return (email && String(x.o.email).toLowerCase() === email) ||
          (digits(r.phone) && digits(x.o.phone) === digits(r.phone)) ||
          String(x.o.name).trim().toLowerCase() === String(r.name).trim().toLowerCase();
      })[0];
      if (match) {
        let changed = false;
        Object.keys(r).forEach(function (k) {
          if (r[k] !== '' && String(r[k]) !== String(match.o[k])) { match.o[k] = r[k]; changed = true; }
        });
        if (!changed) return;
        match.o.updatedBy = user.email;
        match.o.updatedAt = now;
        writeRow_(sh, match.i + 1, headers, types, headers.map(function (k) { return toCell_(match.o[k], types[k]); }));
        updated++;
      } else {
        const o = Object.assign({ status: 'Active', monthlySalary: 0 }, r);
        Object.keys(o).forEach(function (k) { if (o[k] === '') delete o[k]; });
        if (!o.status) o.status = 'Active';
        o.id = newId_('EM');
        o.empCode = nextCode_(codeVals, headers, 'empCode', 'UL-E-');
        o.createdBy = o.updatedBy = user.email;
        o.createdAt = o.updatedAt = now;
        const row = headers.map(function (k) { return toCell_(o[k], types[k]); });
        writeRow_(sh, next++, headers, types, row);
        codeVals.push(row);
        existing.push({ i: next - 2, o: o });
        created++;
      }
    });
  } finally {
    lock.releaseLock();
  }
  const settings = readSettings_();
  if (settings.employeeSource && source === settings.employeeSource.tab) {
    const src = settings.employeeSource;
    src.lastSync = new Date().toISOString();
    src.lastSyncBy = user.email;
    writeSettings_(user, [['employeeSource', src]]);
  }
  if (created || updated) audit_(user, 'sync', 'Employees', '', 'From sheet "' + source + '": ' + created + ' added, ' + updated + ' updated');
  return { created: created, updated: updated, records: readTable_('Employees'), settings: readSettings_() };
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
function audit_(user, action, table, id, details) {
  try {
    sheet_('AuditLog').appendRow([new Date().toISOString(), user.email, action, table, id || '', String(details || '').slice(0, 500)]);
  } catch (e) { /* audit must never block a save */ }
}

function auditRows_(user, limit) {
  needRole_(user, ['Admin']);
  const sh = sheet_('AuditLog');
  const n = Math.min(Number(limit) || 300, 2000);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const start = Math.max(2, last - n + 1);
  return sh.getRange(start, 1, last - start + 1, 6).getValues().reverse().map(function (r) {
    return { timestamp: r[0] instanceof Date ? r[0].toISOString() : String(r[0]), user: r[1], action: r[2], table: r[3], recordId: r[4], details: r[5] };
  });
}

// ---------------------------------------------------------------------------
// Sheet helpers
// ---------------------------------------------------------------------------
function ss_() {
  return SS_ || (SS_ = SpreadsheetApp.openById(SPREADSHEET_ID));
}

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh && SCHEMA[name]) {
    // Tabs added in later versions are created on first use.
    sh = ss.insertSheet(name);
    const fields = fields_(name);
    sh.getRange(1, 1, 1, fields.length).setValues([fields.map(function (f) { return f[0]; })])
      .setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
  if (!sh) throw err_('Sheet tab "' + name + '" is missing. Run setup() once from the Apps Script editor.');
  ensureColumns_(sh, name);
  return sh;
}

// Columns added in later versions are appended to existing tabs on first use.
const CHECKED_COLUMNS_ = {};
function ensureColumns_(sh, name) {
  if (!SCHEMA[name] || CHECKED_COLUMNS_[name]) return;
  CHECKED_COLUMNS_[name] = true;
  const lastCol = sh.getLastColumn();
  const headers = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  const missing = fields_(name).map(function (f) { return f[0]; }).filter(function (f) { return headers.indexOf(f) < 0; });
  if (missing.length && sh.getMaxColumns() < headers.length + missing.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length + missing.length - sh.getMaxColumns());
  if (missing.length) sh.getRange(1, headers.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
}

function fields_(table) {
  return SCHEMA[table].fields.split(/\s+/).filter(String).map(function (f) {
    const p = f.split(':');
    return [p[0], p[1] || 'text'];
  });
}

function types_(table) {
  const t = {};
  fields_(table).forEach(function (f) { t[f[0]] = f[1]; });
  return t;
}

function numberFormat_(type) {
  if (type === 'number') return '0.##';
  if (type === 'date') return 'yyyy-mm-dd';
  return '@';
}

function normalize_(v, type) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), type === 'month' ? 'yyyy-MM' : 'yyyy-MM-dd');
  }
  if (type === 'number') return v === '' || v === null ? '' : Number(v) || 0;
  return v === null || v === undefined ? '' : String(v);
}

function toCell_(v, type) {
  if (type === 'number') return v === '' || v === null || v === undefined ? '' : Number(v);
  return v === null || v === undefined ? '' : v;
}

function rowToObj_(headers, row, types) {
  const o = {};
  headers.forEach(function (k, j) {
    if (k) o[k] = normalize_(row[j], types[k]);
  });
  return o;
}

function readTable_(name) {
  if (TABLE_MEMO_) {
    if (!TABLE_MEMO_[name]) TABLE_MEMO_[name] = readTableRaw_(name);
    return TABLE_MEMO_[name].map(function (r) { return Object.assign({}, r); });
  }
  return readTableRaw_(name);
}

function readTableRaw_(name) {
  const values = sheet_(name).getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(String);
  const types = types_(name);
  const idCol = headers.indexOf('id') >= 0 ? headers.indexOf('id') : 0;
  const out = [];
  for (let i = 1; i < values.length; i++) {
    if (values[i][idCol] === '' || values[i][idCol] === null) continue;
    out.push(rowToObj_(headers, values[i], types));
  }
  return out;
}

function writeRow_(sh, rowNum, headers, types, row) {
  if (rowNum > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  const formats = headers.map(function (k) { return types[k] ? numberFormat_(types[k]) : 'General'; });
  sh.getRange(rowNum, 1, 1, headers.length).setNumberFormats([formats]).setValues([row]);
}

function appendObj_(table, obj) {
  const sh = sheet_(table);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const types = types_(table);
  writeRow_(sh, sh.getLastRow() + 1, headers, types, headers.map(function (k) { return toCell_(obj[k], types[k]); }));
}

function patchRow_(table, id, patch) {
  const sh = sheet_(table);
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  const idCol = headers.indexOf('id');
  const types = types_(table);
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]) === String(id)) {
      const row = headers.map(function (k, j) { return k in patch ? toCell_(patch[k], types[k]) : values[i][j]; });
      writeRow_(sh, i + 1, headers, types, row);
      return;
    }
  }
  throw err_('Record not found');
}

function newId_(prefix) {
  const d = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd');
  return prefix + '-' + d + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
}

function nextCode_(values, headers, col, prefix) {
  const c = headers.indexOf(col);
  let max = 0;
  for (let i = 1; i < values.length; i++) {
    const m = String(values[i][c] || '').match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + String(max + 1).padStart(4, '0');
}

// ---------------------------------------------------------------------------
// One-time setup — run from the Apps Script editor (Run ▶ setup)
// ---------------------------------------------------------------------------
function setup() {
  const ss = ss_();
  Object.keys(SCHEMA).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const fields = fields_(name);
    const lastCol = sh.getLastColumn();
    const headers = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
    const missing = fields.filter(function (f) { return headers.indexOf(f[0]) < 0; }).map(function (f) { return f[0]; });
    if (missing.length && sh.getMaxColumns() < headers.length + missing.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length + missing.length - sh.getMaxColumns());
  if (missing.length) sh.getRange(1, headers.length + 1, 1, missing.length).setValues([missing]);
    const all = headers.concat(missing);
    const rows = Math.max(sh.getMaxRows() - 1, 1);
    fields.forEach(function (f) {
      sh.getRange(2, all.indexOf(f[0]) + 1, rows, 1).setNumberFormat(numberFormat_(f[1]));
    });
    sh.getRange(1, 1, 1, all.length).setFontWeight('bold').setBackground('#1e293b').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  });

  const users = readTable_('Users');
  const created = [];
  SEED_USERS.forEach(function (s) {
    if (users.some(function (u) { return u.email.toLowerCase() === s.email; })) return;
    const pw = 'UL@' + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    const u = Object.assign({}, s, { id: newId_('US'), status: 'Active', mustChange: 'TRUE', createdBy: 'setup', createdAt: new Date().toISOString() });
    setPassword_(u, pw);
    appendObj_('Users', u);
    created.push(s.email + '  →  ' + pw);
  });

  Logger.log('Setup complete. Sheet tabs are ready.');
  if (created.length) {
    Logger.log('One-time passwords (each member must change it on first login):');
    created.forEach(function (c) { Logger.log(c); });
  } else {
    Logger.log('No new members created (they already exist).');
  }
}

/**
 * Emergency password reset from the editor, e.g. if every Admin is locked out.
 * Edit the two values, run it once, then clear them again.
 */
function emergencyResetPassword() {
  const EMAIL = '';
  const NEW_PASSWORD = '';
  if (!EMAIL || !NEW_PASSWORD) throw new Error('Fill EMAIL and NEW_PASSWORD inside the function first');
  const u = readTable_('Users').filter(function (x) { return x.email.toLowerCase() === EMAIL.toLowerCase(); })[0];
  if (!u) throw new Error('No member with that email');
  const patch = { status: 'Active', mustChange: 'TRUE' };
  setPassword_(patch, NEW_PASSWORD);
  patchRow_('Users', u.id, patch);
  CacheService.getScriptCache().remove('fail_' + u.email.toLowerCase());
  Logger.log('Password reset for ' + u.email);
}
