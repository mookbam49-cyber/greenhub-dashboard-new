require("dotenv").config();
const multer = require("multer");
const express = require("express");
const path = require("path");
const fs = require("fs");
const XLSX = require("xlsx");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const excelPath = path.join(__dirname, "data", "kpi.xlsx");
const overridePath = path.join(__dirname, "data", "override.json");
const recyclePath = path.join(__dirname, "data", "recycle.json");
const activityLogPath = path.join(__dirname, "data", "activity-log.json");
const MAX_ACTIVITY_LOG = 500;

const DATABASE_URL = process.env.DATABASE_URL || "";
const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false }
    })
  : null;
let databaseReady = false;


const upload = multer({
  storage: multer.diskStorage({
    destination: function (req, file, cb) {
      cb(null, path.join(__dirname, "data"));
    },
    filename: function (req, file, cb) {
      cb(null, "kpi.xlsx");
    }
  }),
  fileFilter: function (req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();

    if (![".xlsx", ".xls"].includes(ext)) {
      return cb(new Error("อนุญาตเฉพาะไฟล์ Excel .xlsx หรือ .xls เท่านั้น"));
    }

    cb(null, true);
  }
});

const sessions = new Map();

function parseCookies(cookieHeader = "") {
  return cookieHeader.split(";").reduce((cookies, part) => {
    const [key, ...rest] = part.trim().split("=");
    if (!key) return cookies;
    cookies[key] = decodeURIComponent(rest.join("="));
    return cookies;
  }, {});
}

function createSession(user) {
  const token = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const now = new Date().toISOString();

  sessions.set(token, {
    ...user,
    loginAt: now,
    lastSeen: now,
    currentPage: "-"
  });

  return token;
}

function getUserFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || "");
  const token = cookies.greenhub_session;
  return token && sessions.has(token) ? sessions.get(token) : null;
}

function setLoginCookie(res, token) {
  res.setHeader(
    "Set-Cookie",
    `greenhub_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 8}`
  );
}

function clearLoginCookie(res) {
  res.setHeader("Set-Cookie", "greenhub_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
}

function requireAdmin(req, res, next) {
  if (!req.currentUser || req.currentUser.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "เฉพาะผู้ดูแลระบบเท่านั้นที่แก้ไขข้อมูลได้"
    });
  }
  next();
}

function loadWorkbook() {
  if (!fs.existsSync(excelPath)) {
    throw new Error(`ไม่พบไฟล์ Excel ที่ ${excelPath}`);
  }
  return XLSX.readFile(excelPath);
}

function ensureOverrideFile() {
  const dataDir = path.dirname(overridePath);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(overridePath)) {
    fs.writeFileSync(overridePath, JSON.stringify({}, null, 2), "utf8");
  }
}

function loadOverrides() {
  ensureOverrideFile();
  try {
    return JSON.parse(fs.readFileSync(overridePath, "utf8"));
  } catch (error) {
    return {};
  }
}

function saveOverrides(data) {
  ensureOverrideFile();
  fs.writeFileSync(overridePath, JSON.stringify(data, null, 2), "utf8");
}

function ensureRecycleFile() {
  const dataDir = path.dirname(recyclePath);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(recyclePath)) {
    const defaultRecycle = [
      { id: "r1", date: "2026-06-02", type: "พลาสติก", weight: 12.5, recorder: "Admin" },
      { id: "r2", date: "2026-06-02", type: "กระดาษ", weight: 8.0, recorder: "Admin" },
      { id: "r3", date: "2026-06-01", type: "ขวดแก้ว", weight: 5.2, recorder: "Admin" }
    ];
    fs.writeFileSync(recyclePath, JSON.stringify(defaultRecycle, null, 2), "utf8");
  }
}

function loadRecycleItems() {
  ensureRecycleFile();
  try {
    return JSON.parse(fs.readFileSync(recyclePath, "utf8"));
  } catch (error) {
    return [];
  }
}

function saveRecycleItems(items) {
  ensureRecycleFile();
  fs.writeFileSync(recyclePath, JSON.stringify(items, null, 2), "utf8");
}

function makeId(prefix = "id") {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}


function ensureActivityLogFile() {
  const dataDir = path.dirname(activityLogPath);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(activityLogPath)) {
    fs.writeFileSync(activityLogPath, JSON.stringify([], null, 2), "utf8");
  }
}

function loadActivityLog() {
  ensureActivityLogFile();
  try {
    const data = JSON.parse(fs.readFileSync(activityLogPath, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch (error) {
    return [];
  }
}

function saveActivityLog(items) {
  ensureActivityLogFile();
  fs.writeFileSync(
    activityLogPath,
    JSON.stringify(items.slice(-MAX_ACTIVITY_LOG), null, 2),
    "utf8"
  );
}

function getClientIp(req) {
  if (!req || !req.headers) return "unknown";

  const forwardedFor = req.headers["x-forwarded-for"];
  if (forwardedFor) {
    return String(forwardedFor).split(",")[0].trim().replace("::ffff:", "");
  }

  return String(
    req.ip ||
    req.connection?.remoteAddress ||
    req.socket?.remoteAddress ||
    "unknown"
  ).replace("::ffff:", "");
}

function getPageTitle(pathname) {
  if (pathname === "/") return "Dashboard";
  if (pathname === "/departments") return "หน่วยงาน";
  if (pathname.startsWith("/departments/")) return "รายละเอียดหน่วยงาน";
  if (pathname === "/recycle") return "Recycle";
  if (pathname === "/reports") return "Reports";
  if (pathname === "/settings") return "Settings";
  return pathname || "-";
}

function isTrackablePage(req) {
  if (!req || req.method !== "GET") return false;
  if (!req.currentUser) return false;
  if (req.path.startsWith("/api/")) return false;
  if (req.path.startsWith("/css/") || req.path.startsWith("/js/") || req.path.startsWith("/images/")) return false;
  if (["/login", "/logout", "/favicon.ico"].includes(req.path)) return false;
  return true;
}

function recordActivity(req, action = "เข้าชมหน้าเว็บ") {
  if (!req || !req.currentUser) return;

  const logs = loadActivityLog();
  const page = getPageTitle(req.path || "");

  logs.push({
    id: makeId("act"),
    timestamp: new Date().toISOString(),
    action,
    path: req.path || "",
    page,
    username: req.currentUser.username,
    name: req.currentUser.name,
    employeeId: req.currentUser.employeeId || "",
    role: req.currentUser.role,
    roleLabel: req.currentUser.roleLabel,
    ip: getClientIp(req)
  });

  req.currentUser.currentPage = page;
  req.currentUser.lastSeen = new Date().toISOString();

  saveActivityLog(logs);
  recordActivityToDb(req, action).catch(() => {});
}

function getOnlineUsers() {
  const now = Date.now();
  const unique = new Map();

  Array.from(sessions.values()).forEach(user => {
    const lastSeenTime = user.lastSeen ? new Date(user.lastSeen).getTime() : 0;
    const isOnline = now - lastSeenTime <= 5 * 60 * 1000;

    if (!isOnline) return;

    const key = user.role === "visitor" ? user.employeeId : user.username;

    unique.set(key, {
      username: user.username,
      name: user.name,
      employeeId: user.employeeId || "",
      role: user.role,
      roleLabel: user.roleLabel,
      loginAt: user.loginAt,
      lastSeen: user.lastSeen,
      currentPage: user.currentPage || "-"
    });
  });

  return Array.from(unique.values()).sort((a, b) =>
    String(b.lastSeen).localeCompare(String(a.lastSeen))
  );
}


async function queryDb(sql, params = []) {
  if (!pool || !databaseReady) return null;
  return pool.query(sql, params);
}

async function ensureDatabase() {
  if (!pool) {
    console.log("DATABASE_URL not found. KPI CSR will use local Excel/JSON files.");
    return false;
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS employees (
        id SERIAL PRIMARY KEY,
        employee_key TEXT UNIQUE,
        employee_id TEXT,
        name TEXT,
        main_group TEXT,
        main_department TEXT,
        sub_department TEXT,
        summary_department TEXT,
        activity_count INTEGER DEFAULT 0,
        row_number INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS departments (
        id SERIAL PRIMARY KEY,
        department TEXT UNIQUE,
        summary_name TEXT,
        total INTEGER DEFAULT 0,
        joined_two INTEGER DEFAULT 0,
        joined_one INTEGER DEFAULT 0,
        not_joined INTEGER DEFAULT 0,
        percent INTEGER DEFAULT 0,
        kpi INTEGER DEFAULT 0,
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        username TEXT,
        name TEXT,
        employee_id TEXT,
        role TEXT,
        role_label TEXT,
        action TEXT,
        page TEXT,
        path TEXT,
        ip TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS uploaded_files (
        id SERIAL PRIMARY KEY,
        file_name TEXT,
        uploaded_by TEXT,
        uploaded_at TIMESTAMP DEFAULT NOW()
      );
    `);

    databaseReady = true;

    const count = await pool.query("SELECT COUNT(*)::int AS count FROM employees");
    if ((count.rows[0]?.count || 0) === 0 && fs.existsSync(excelPath)) {
      await importExcelToDatabase("system-startup");
    }

    console.log("Neon Database connected successfully.");
    return true;
  } catch (error) {
    databaseReady = false;
    console.error("Cannot connect Neon Database, fallback to local files:", error.message);
    return false;
  }
}

async function importExcelToDatabase(uploadedBy = "Admin") {
  if (!pool) return false;

  const employees = readEmployees();
  const departments = buildDepartmentSummary();

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query("TRUNCATE TABLE employees RESTART IDENTITY CASCADE");
    await client.query("TRUNCATE TABLE departments RESTART IDENTITY CASCADE");

    for (const employee of employees) {
      await client.query(
        `INSERT INTO employees (
          employee_key, employee_id, name, main_group, main_department,
          sub_department, summary_department, activity_count, row_number, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
        ON CONFLICT (employee_key) DO UPDATE SET
          employee_id = EXCLUDED.employee_id,
          name = EXCLUDED.name,
          main_group = EXCLUDED.main_group,
          main_department = EXCLUDED.main_department,
          sub_department = EXCLUDED.sub_department,
          summary_department = EXCLUDED.summary_department,
          activity_count = EXCLUDED.activity_count,
          row_number = EXCLUDED.row_number,
          updated_at = NOW()`,
        [
          employee.employeeKey,
          employee.employeeId,
          employee.name,
          employee.mainGroup,
          employee.mainDepartment,
          employee.subDepartment,
          employee.summaryDepartment || "",
          employee.activityCount,
          employee.rowNumber || null
        ]
      );
    }

    for (const item of departments) {
      await client.query(
        `INSERT INTO departments (
          department, summary_name, total, joined_two, joined_one,
          not_joined, percent, kpi, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
        ON CONFLICT (department) DO UPDATE SET
          summary_name = EXCLUDED.summary_name,
          total = EXCLUDED.total,
          joined_two = EXCLUDED.joined_two,
          joined_one = EXCLUDED.joined_one,
          not_joined = EXCLUDED.not_joined,
          percent = EXCLUDED.percent,
          kpi = EXCLUDED.kpi,
          updated_at = NOW()`,
        [
          item.department,
          item.summaryName,
          item.total,
          item.joinedTwo,
          item.joinedOne,
          item.notJoined,
          item.percent,
          item.kpi
        ]
      );
    }

    await client.query(
      "INSERT INTO uploaded_files (file_name, uploaded_by) VALUES ($1,$2)",
      ["kpi.xlsx", uploadedBy]
    );

    await client.query("COMMIT");
    databaseReady = true;
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function readEmployeesData() {
  if (!pool || !databaseReady) return readEmployees();

  const result = await pool.query(`
    SELECT
      employee_key,
      employee_id,
      name,
      main_group,
      main_department,
      sub_department,
      summary_department,
      activity_count,
      row_number
    FROM employees
    ORDER BY id ASC
  `);

  return result.rows.map(row => {
    const statusData = getActivityStatus(row.activity_count);

    return {
      employeeKey: row.employee_key,
      employeeId: row.employee_id,
      name: row.name,
      mainGroup: row.main_group,
      mainDepartment: row.main_department || "-",
      subDepartment: row.sub_department || "-",
      summaryDepartment: row.summary_department || "",
      activityCount: toNumber(row.activity_count),
      rowNumber: row.row_number,
      status: statusData.status,
      statusClass: statusData.statusClass
    };
  });
}

async function buildDepartmentSummaryData() {
  if (!pool || !databaseReady) return buildDepartmentSummary();

  const employees = await readEmployeesData();
  const groupNames = [...new Set(employees.map(item => item.mainGroup))];

  return groupNames.map(name => {
    const groupEmployees = employees.filter(employee => employee.mainGroup === name);
    const total = groupEmployees.length;
    const joinedTwo = groupEmployees.filter(employee => employee.activityCount >= 2).length;
    const joinedOne = groupEmployees.filter(employee => employee.activityCount === 1).length;
    const notJoined = groupEmployees.filter(employee => employee.activityCount === 0).length;
    const joined = joinedTwo + joinedOne;
    const percent = total > 0 ? Math.round((joined / total) * 100) : 0;

    return {
      department: name,
      summaryName: name,
      total,
      joinedTwo,
      joinedOne,
      joined,
      notJoined,
      percent,
      kpi: percent >= 100 ? 5 : percent >= 80 ? 4 : percent >= 60 ? 3 : percent >= 40 ? 2 : 1,
      children: []
    };
  });
}

async function readDashboardDataAsync() {
  const departments = await buildDepartmentSummaryData();

  const totalEmployees = departments.reduce((sum, item) => sum + item.total, 0);
  const totalJoinedTwo = departments.reduce((sum, item) => sum + item.joinedTwo, 0);
  const totalJoinedOne = departments.reduce((sum, item) => sum + item.joinedOne, 0);
  const totalNotJoined = departments.reduce((sum, item) => sum + item.notJoined, 0);
  const totalJoined = totalJoinedTwo + totalJoinedOne;

  return {
    totalEmployees,
    totalJoined,
    totalJoinedTwo,
    totalJoinedOne,
    totalNotJoined,
    participationRate: totalEmployees > 0 ? Math.round((totalJoined / totalEmployees) * 100) : 0,
    recycleWeight: 11657.1,
    departments: departments.map(item => ({
      department: item.department,
      summaryName: item.summaryName,
      total: item.total,
      joinedTwo: item.joinedTwo,
      joinedOne: item.joinedOne,
      joined: item.joined,
      notJoined: item.notJoined,
      percent: item.percent,
      kpi: item.kpi
    }))
  };
}

async function getEmployeeLoginMapAsync() {
  const employees = await readEmployeesData();
  const map = new Map();

  employees.forEach(employee => {
    const id = String(employee.employeeId || "").trim();
    if (!id || map.has(id)) return;
    map.set(id, {
      username: id,
      name: employee.name || id,
      employeeId: id,
      role: "visitor",
      roleLabel: "ผู้เข้าชม"
    });
  });

  return map;
}

async function saveEmployeeActivityToDb(employeeKey, activityCount) {
  if (!pool || !databaseReady) return false;

  await pool.query(
    "UPDATE employees SET activity_count = $1, updated_at = NOW() WHERE employee_key = $2",
    [activityCount, employeeKey]
  );

  return true;
}

async function recordActivityToDb(req, action = "เข้าชมหน้าเว็บ") {
  if (!pool || !databaseReady || !req || !req.currentUser) return false;

  const page = getPageTitle(req.path || "");

  await pool.query(
    `INSERT INTO activity_logs
      (username, name, employee_id, role, role_label, action, page, path, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      req.currentUser.username,
      req.currentUser.name,
      req.currentUser.employeeId || "",
      req.currentUser.role,
      req.currentUser.roleLabel,
      action,
      page,
      req.path || "",
      getClientIp(req)
    ]
  );

  return true;
}

async function loadActivityLogData() {
  if (!pool || !databaseReady) return loadActivityLog().slice(-100).reverse();

  const result = await pool.query(`
    SELECT
      id,
      created_at AS timestamp,
      action,
      path,
      page,
      username,
      name,
      employee_id AS "employeeId",
      role,
      role_label AS "roleLabel",
      ip
    FROM activity_logs
    ORDER BY created_at DESC
    LIMIT 100
  `);

  return result.rows;
}

app.use((req, res, next) => {
  const user = getUserFromRequest(req);

  if (user) {
    user.lastSeen = new Date().toISOString();
  }

  req.currentUser = user;
  res.locals.currentUser = user;
  res.locals.isAdmin = user && user.role === "admin";
  res.locals.isVisitor = user && user.role === "visitor";
  next();
});

function cleanSheetName(sheetName) {
  return String(sheetName || "").replace(/^\d+\./, "").trim();
}

function normalizeText(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/[.]/g, "");
}

function toNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function isEmployeeId(value) {
  if (value === null || value === undefined || value === "") return false;
  return /^\d+$/.test(String(value).trim());
}

function getActivityStatus(activityCount) {
  const count = toNumber(activityCount);

  if (count >= 2) {
    return {
      status: "เข้าร่วม 2 กิจกรรมขึ้นไป",
      statusClass: "status-green"
    };
  }

  if (count === 1) {
    return {
      status: "เข้าร่วม 1 ครั้ง",
      statusClass: "status-amber"
    };
  }

  return {
    status: "ยังไม่เข้าร่วม",
    statusClass: "status-red"
  };
}

function getDetailSheetNames(workbook) {
  return workbook.SheetNames.filter(name => /^\d+\./.test(name));
}

function findTotalColumn(rows) {
  // หา column "รวมทั้งหมด" จากหัวตารางจริง เพราะแต่ละชีตไม่ได้อยู่ column เดียวกันเสมอ
  for (let r = 0; r < Math.min(rows.length, 7); r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const text = String(row[c] || "").replace(/\s+/g, "");
      if (text.includes("รวมทั้งหมด")) return c;
    }
  }

  // fallback สำหรับชีตส่วนใหญ่
  return 32;
}

function readSummaryGroups(workbook) {
  const sheet = workbook.Sheets["Summary"];
  if (!sheet) return [];

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
  const detailSheetNames = getDetailSheetNames(workbook).map(cleanSheetName);

  const groups = [];
  let current = null;
  let sheetIndex = 0;

  for (let i = 3; i < rows.length; i++) {
    const row = rows[i] || [];
    const orderNo = row[1];
    const departmentName = String(row[2] || "").trim();
    const total = toNumber(row[3]);
    const joinedTwoFromSummary = toNumber(row[4]);
    const joinedOneFromSummary = toNumber(row[5]);
    const notJoinedFromSummary = toNumber(row[6]);
    const percentFromSummary = row[7];
    const kpiFromSummary = toNumber(row[8]);

    if (departmentName.includes("ภาพรวม")) break;
    if (departmentName === "หน่วยงาน") continue;
    if (!departmentName && total === 0) continue;

    const isMainRow = orderNo !== "" && orderNo !== null && orderNo !== undefined && departmentName;

    if (isMainRow) {
      if (current) groups.push(current);

      current = {
        department: detailSheetNames[sheetIndex] || departmentName,
        summaryName: departmentName,
        children: []
      };

      sheetIndex++;
    }

    if (current && departmentName && total > 0) {
      current.children.push({
        department: departmentName,
        total,
        joinedTwoFromSummary,
        joinedOneFromSummary,
        notJoinedFromSummary,
        percentFromSummary,
        kpiFromSummary
      });
    }
  }

  if (current) groups.push(current);
  return groups;
}

function readRawEmployeesForSheet(workbook, sheetName) {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
  const totalColumn = findTotalColumn(rows);
  const mainGroup = cleanSheetName(sheetName);

  const employees = [];

  rows.forEach((row, index) => {
    if (index < 4) return;

    const employeeId = String(row[1] || "").trim();
    const firstName = String(row[2] || "").trim();
    const lastName = String(row[3] || "").trim();
    const mainDepartment = String(row[4] || "").trim();
    const subDepartment = String(row[5] || "").trim();

    if (!isEmployeeId(employeeId) || !firstName) return;

    // ไม่นับทดลองงาน เพราะใน Summary รวมจริงมี 618 คน ไม่รวมกลุ่มทดลองงาน
    if (mainDepartment.includes("ทดลองงาน")) return;

    const activityCount = toNumber(row[totalColumn]);
    const statusData = getActivityStatus(activityCount);

    employees.push({
      rowNumber: index + 1,
      employeeId,
      name: `${firstName} ${lastName}`.trim(),
      mainGroup,
      mainDepartment: mainDepartment || "-",
      subDepartment: subDepartment || "-",
      activityCount,
      status: statusData.status,
      statusClass: statusData.statusClass
    });
  });

  return employees;
}

function employeeMatchesSummaryChild(employee, childName) {
  const child = normalizeText(childName);
  const mainDepartment = normalizeText(employee.mainDepartment);
  const subDepartment = employee.subDepartment === "-" ? "" : normalizeText(employee.subDepartment);

  if (child.toLowerCase() === "planner") {
    return !subDepartment || subDepartment.toLowerCase() === "planner";
  }

  return (
    subDepartment === child ||
    mainDepartment === child ||
    subDepartment.includes(child) ||
    mainDepartment.includes(child)
  );
}

function selectEmployeesBySummary(workbook, group) {
  const sheetName = getDetailSheetNames(workbook).find(name => cleanSheetName(name) === group.department);
  if (!sheetName) return [];

  const rawEmployees = readRawEmployeesForSheet(workbook, sheetName);
  const selected = [];
  const usedIndexes = new Set();

  group.children.forEach(child => {
    const candidateIndexes = [];

    rawEmployees.forEach((employee, index) => {
      if (usedIndexes.has(index)) return;
      if (employeeMatchesSummaryChild(employee, child.department)) {
        candidateIndexes.push(index);
      }
    });

    // ถ้าชีตจริงมีชื่อหน่วยย่อยไม่ตรงกับ Summary ให้เติมจากแถวที่ยังไม่ถูกใช้ตามลำดับใน Excel
    // เพื่อให้จำนวนรวมตรงกับ Summary 618 คนเสมอ
    if (candidateIndexes.length < child.total) {
      rawEmployees.forEach((employee, index) => {
        if (usedIndexes.has(index)) return;
        if (candidateIndexes.includes(index)) return;
        candidateIndexes.push(index);
      });
    }

    candidateIndexes.slice(0, child.total).forEach(index => {
      usedIndexes.add(index);
      selected.push({
        ...rawEmployees[index],
        summaryDepartment: child.department
      });
    });
  });

  return selected;
}

function readEmployees() {
  const workbook = loadWorkbook();
  const overrides = loadOverrides();
  const groups = readSummaryGroups(workbook);
  const employees = [];

  groups.forEach(group => {
    employees.push(...selectEmployeesBySummary(workbook, group));
  });

  return employees.map(employee => {
    const overrideKey = `${employee.employeeId}__${employee.rowNumber}`;
    const legacyKey = employee.employeeId;

    let activityCount = employee.activityCount;

    if (overrides[overrideKey] !== undefined) {
      activityCount = toNumber(overrides[overrideKey].activityCount);
    } else if (overrides[legacyKey] !== undefined) {
      activityCount = toNumber(overrides[legacyKey].activityCount);
    }

    const statusData = getActivityStatus(activityCount);

    return {
      ...employee,
      employeeKey: overrideKey,
      activityCount,
      status: statusData.status,
      statusClass: statusData.statusClass
    };
  });
}

function buildDepartmentSummary() {
  const workbook = loadWorkbook();
  const groups = readSummaryGroups(workbook);
  const employees = readEmployees();

  return groups.map(group => {
    const groupEmployees = employees.filter(employee => employee.mainGroup === group.department);
    const totalFromSummary = group.children.reduce((sum, child) => sum + child.total, 0);

    const joinedTwo = groupEmployees.filter(employee => employee.activityCount >= 2).length;
    const joinedOne = groupEmployees.filter(employee => employee.activityCount === 1).length;
    const notJoined = totalFromSummary - joinedTwo - joinedOne;
    const joined = joinedTwo + joinedOne;
    const percent = totalFromSummary > 0 ? Math.round((joined / totalFromSummary) * 100) : 0;

    return {
      department: group.department,
      summaryName: group.summaryName,
      total: totalFromSummary,
      joinedTwo,
      joinedOne,
      joined,
      notJoined: Math.max(0, notJoined),
      percent,
      kpi: percent >= 100 ? 5 : percent >= 80 ? 4 : percent >= 60 ? 3 : percent >= 40 ? 2 : 1,
      children: group.children
    };
  });
}

function readDashboardData() {
  const departments = buildDepartmentSummary();

  const totalEmployees = departments.reduce((sum, item) => sum + item.total, 0);
  const totalJoinedTwo = departments.reduce((sum, item) => sum + item.joinedTwo, 0);
  const totalJoinedOne = departments.reduce((sum, item) => sum + item.joinedOne, 0);
  const totalNotJoined = departments.reduce((sum, item) => sum + item.notJoined, 0);
  const totalJoined = totalJoinedTwo + totalJoinedOne;

  return {
    totalEmployees,
    totalJoined,
    totalJoinedTwo,
    totalJoinedOne,
    totalNotJoined,
    participationRate: totalEmployees > 0 ? Math.round((totalJoined / totalEmployees) * 100) : 0,
    recycleWeight: 11657.1,
    departments: departments.map(item => ({
      department: item.department,
      summaryName: item.summaryName,
      total: item.total,
      joinedTwo: item.joinedTwo,
      joinedOne: item.joinedOne,
      joined: item.joined,
      notJoined: item.notJoined,
      percent: item.percent,
      kpi: item.kpi
    }))
  };
}

function getEmployeeLoginMap() {
  const employees = readEmployees();
  const map = new Map();

  employees.forEach(employee => {
    const id = String(employee.employeeId || "").trim();
    if (!id || map.has(id)) return;
    map.set(id, {
      username: id,
      name: employee.name || id,
      employeeId: id,
      role: "visitor",
      roleLabel: "ผู้เข้าชม"
    });
  });

  return map;
}

function requireLogin(req, res, next) {
  if (req.currentUser) return next();
  if (req.path.startsWith("/api/")) {
    return res.status(401).json({ success: false, message: "กรุณาเข้าสู่ระบบ" });
  }
  return res.redirect("/login");
}

function allowVisitorDepartmentsOnly(req, res, next) {
  if (!req.currentUser) return next();
  if (req.currentUser.role !== "visitor") return next();

  const allowedPage = req.path === "/departments" || req.path.startsWith("/departments/") || req.path === "/logout";
  const allowedApi = req.path === "/api/me" || req.path === "/api/departments" || req.path.startsWith("/api/departments/");

  if (req.path.startsWith("/api/") && !allowedApi) {
    return res.status(403).json({ success: false, message: "ผู้เข้าชมดูได้เฉพาะข้อมูลหน่วยงาน" });
  }

  if (!req.path.startsWith("/api/") && !allowedPage) {
    return res.redirect("/departments");
  }

  next();
}

app.get("/login", (req, res) => {
  if (req.currentUser) {
    return res.redirect(req.currentUser.role === "admin" ? "/" : "/departments");
  }
  res.render("login", { error: "" });
});

app.post("/login", async (req, res) => {
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "").trim();
  const normalizedUsername = username.toLowerCase();

  if ((normalizedUsername === "ptt admin" || normalizedUsername === "admin") && password === "11111") {
    const token = createSession({
      username: "Ptt Admin",
      name: "Ptt Admin",
      role: "admin",
      roleLabel: "ผู้ดูแลระบบ"
    });
    setLoginCookie(res, token);
    recordActivity({ ...req, currentUser: sessions.get(token), path: "/login" }, "เข้าสู่ระบบ");
    return res.redirect("/");
  }

  try {
    const employeeMap = await getEmployeeLoginMapAsync();
    const employeeUser = employeeMap.get(username) || employeeMap.get(password);

    if (employeeUser) {
      const token = createSession(employeeUser);
      setLoginCookie(res, token);
      recordActivity({ ...req, currentUser: sessions.get(token), path: "/login" }, "เข้าสู่ระบบ");
      return res.redirect("/departments");
    }
  } catch (error) {
    return res.render("login", { error: "ไม่สามารถอ่านข้อมูลพนักงานจากไฟล์ Excel ได้" });
  }

  return res.render("login", { error: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง" });
});

app.get("/logout", (req, res) => {
  const cookies = parseCookies(req.headers.cookie || "");
  if (cookies.greenhub_session) sessions.delete(cookies.greenhub_session);
  clearLoginCookie(res);
  res.redirect("/login");
});

app.use(requireLogin);
app.use(allowVisitorDepartmentsOnly);


async function queryDb(sql, params = []) {
  if (!pool || !databaseReady) return null;
  return pool.query(sql, params);
}

async function ensureDatabase() {
  if (!pool) {
    console.log("DATABASE_URL not found. KPI CSR will use local Excel/JSON files.");
    return false;
  }

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS employees (
        id SERIAL PRIMARY KEY,
        employee_key TEXT UNIQUE,
        employee_id TEXT,
        name TEXT,
        main_group TEXT,
        main_department TEXT,
        sub_department TEXT,
        summary_department TEXT,
        activity_count INTEGER DEFAULT 0,
        row_number INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS departments (
        id SERIAL PRIMARY KEY,
        department TEXT UNIQUE,
        summary_name TEXT,
        total INTEGER DEFAULT 0,
        joined_two INTEGER DEFAULT 0,
        joined_one INTEGER DEFAULT 0,
        not_joined INTEGER DEFAULT 0,
        percent INTEGER DEFAULT 0,
        kpi INTEGER DEFAULT 0,
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        username TEXT,
        name TEXT,
        employee_id TEXT,
        role TEXT,
        role_label TEXT,
        action TEXT,
        page TEXT,
        path TEXT,
        ip TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS uploaded_files (
        id SERIAL PRIMARY KEY,
        file_name TEXT,
        uploaded_by TEXT,
        uploaded_at TIMESTAMP DEFAULT NOW()
      );
    `);

    databaseReady = true;

    const count = await pool.query("SELECT COUNT(*)::int AS count FROM employees");
    if ((count.rows[0]?.count || 0) === 0 && fs.existsSync(excelPath)) {
      await importExcelToDatabase("system-startup");
    }

    console.log("Neon Database connected successfully.");
    return true;
  } catch (error) {
    databaseReady = false;
    console.error("Cannot connect Neon Database, fallback to local files:", error.message);
    return false;
  }
}

async function importExcelToDatabase(uploadedBy = "Admin") {
  if (!pool) return false;

  const employees = readEmployees();
  const departments = buildDepartmentSummary();

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query("TRUNCATE TABLE employees RESTART IDENTITY CASCADE");
    await client.query("TRUNCATE TABLE departments RESTART IDENTITY CASCADE");

    for (const employee of employees) {
      await client.query(
        `INSERT INTO employees (
          employee_key, employee_id, name, main_group, main_department,
          sub_department, summary_department, activity_count, row_number, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
        ON CONFLICT (employee_key) DO UPDATE SET
          employee_id = EXCLUDED.employee_id,
          name = EXCLUDED.name,
          main_group = EXCLUDED.main_group,
          main_department = EXCLUDED.main_department,
          sub_department = EXCLUDED.sub_department,
          summary_department = EXCLUDED.summary_department,
          activity_count = EXCLUDED.activity_count,
          row_number = EXCLUDED.row_number,
          updated_at = NOW()`,
        [
          employee.employeeKey,
          employee.employeeId,
          employee.name,
          employee.mainGroup,
          employee.mainDepartment,
          employee.subDepartment,
          employee.summaryDepartment || "",
          employee.activityCount,
          employee.rowNumber || null
        ]
      );
    }

    for (const item of departments) {
      await client.query(
        `INSERT INTO departments (
          department, summary_name, total, joined_two, joined_one,
          not_joined, percent, kpi, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
        ON CONFLICT (department) DO UPDATE SET
          summary_name = EXCLUDED.summary_name,
          total = EXCLUDED.total,
          joined_two = EXCLUDED.joined_two,
          joined_one = EXCLUDED.joined_one,
          not_joined = EXCLUDED.not_joined,
          percent = EXCLUDED.percent,
          kpi = EXCLUDED.kpi,
          updated_at = NOW()`,
        [
          item.department,
          item.summaryName,
          item.total,
          item.joinedTwo,
          item.joinedOne,
          item.notJoined,
          item.percent,
          item.kpi
        ]
      );
    }

    await client.query(
      "INSERT INTO uploaded_files (file_name, uploaded_by) VALUES ($1,$2)",
      ["kpi.xlsx", uploadedBy]
    );

    await client.query("COMMIT");
    databaseReady = true;
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function readEmployeesData() {
  if (!pool || !databaseReady) return readEmployees();

  const result = await pool.query(`
    SELECT
      employee_key,
      employee_id,
      name,
      main_group,
      main_department,
      sub_department,
      summary_department,
      activity_count,
      row_number
    FROM employees
    ORDER BY id ASC
  `);

  return result.rows.map(row => {
    const statusData = getActivityStatus(row.activity_count);

    return {
      employeeKey: row.employee_key,
      employeeId: row.employee_id,
      name: row.name,
      mainGroup: row.main_group,
      mainDepartment: row.main_department || "-",
      subDepartment: row.sub_department || "-",
      summaryDepartment: row.summary_department || "",
      activityCount: toNumber(row.activity_count),
      rowNumber: row.row_number,
      status: statusData.status,
      statusClass: statusData.statusClass
    };
  });
}

async function buildDepartmentSummaryData() {
  if (!pool || !databaseReady) return buildDepartmentSummary();

  const employees = await readEmployeesData();
  const groupNames = [...new Set(employees.map(item => item.mainGroup))];

  return groupNames.map(name => {
    const groupEmployees = employees.filter(employee => employee.mainGroup === name);
    const total = groupEmployees.length;
    const joinedTwo = groupEmployees.filter(employee => employee.activityCount >= 2).length;
    const joinedOne = groupEmployees.filter(employee => employee.activityCount === 1).length;
    const notJoined = groupEmployees.filter(employee => employee.activityCount === 0).length;
    const joined = joinedTwo + joinedOne;
    const percent = total > 0 ? Math.round((joined / total) * 100) : 0;

    return {
      department: name,
      summaryName: name,
      total,
      joinedTwo,
      joinedOne,
      joined,
      notJoined,
      percent,
      kpi: percent >= 100 ? 5 : percent >= 80 ? 4 : percent >= 60 ? 3 : percent >= 40 ? 2 : 1,
      children: []
    };
  });
}

async function readDashboardDataAsync() {
  const departments = await buildDepartmentSummaryData();

  const totalEmployees = departments.reduce((sum, item) => sum + item.total, 0);
  const totalJoinedTwo = departments.reduce((sum, item) => sum + item.joinedTwo, 0);
  const totalJoinedOne = departments.reduce((sum, item) => sum + item.joinedOne, 0);
  const totalNotJoined = departments.reduce((sum, item) => sum + item.notJoined, 0);
  const totalJoined = totalJoinedTwo + totalJoinedOne;

  return {
    totalEmployees,
    totalJoined,
    totalJoinedTwo,
    totalJoinedOne,
    totalNotJoined,
    participationRate: totalEmployees > 0 ? Math.round((totalJoined / totalEmployees) * 100) : 0,
    recycleWeight: 11657.1,
    departments: departments.map(item => ({
      department: item.department,
      summaryName: item.summaryName,
      total: item.total,
      joinedTwo: item.joinedTwo,
      joinedOne: item.joinedOne,
      joined: item.joined,
      notJoined: item.notJoined,
      percent: item.percent,
      kpi: item.kpi
    }))
  };
}

async function getEmployeeLoginMapAsync() {
  const employees = await readEmployeesData();
  const map = new Map();

  employees.forEach(employee => {
    const id = String(employee.employeeId || "").trim();
    if (!id || map.has(id)) return;
    map.set(id, {
      username: id,
      name: employee.name || id,
      employeeId: id,
      role: "visitor",
      roleLabel: "ผู้เข้าชม"
    });
  });

  return map;
}

async function saveEmployeeActivityToDb(employeeKey, activityCount) {
  if (!pool || !databaseReady) return false;

  await pool.query(
    "UPDATE employees SET activity_count = $1, updated_at = NOW() WHERE employee_key = $2",
    [activityCount, employeeKey]
  );

  return true;
}

async function recordActivityToDb(req, action = "เข้าชมหน้าเว็บ") {
  if (!pool || !databaseReady || !req || !req.currentUser) return false;

  const page = getPageTitle(req.path || "");

  await pool.query(
    `INSERT INTO activity_logs
      (username, name, employee_id, role, role_label, action, page, path, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      req.currentUser.username,
      req.currentUser.name,
      req.currentUser.employeeId || "",
      req.currentUser.role,
      req.currentUser.roleLabel,
      action,
      page,
      req.path || "",
      getClientIp(req)
    ]
  );

  return true;
}

async function loadActivityLogData() {
  if (!pool || !databaseReady) return loadActivityLog().slice(-100).reverse();

  const result = await pool.query(`
    SELECT
      id,
      created_at AS timestamp,
      action,
      path,
      page,
      username,
      name,
      employee_id AS "employeeId",
      role,
      role_label AS "roleLabel",
      ip
    FROM activity_logs
    ORDER BY created_at DESC
    LIMIT 100
  `);

  return result.rows;
}

app.use((req, res, next) => {
  if (isTrackablePage(req)) recordActivity(req);
  next();
});

app.get("/", (req, res) => {
  res.render("dashboard");
});

app.get("/departments", (req, res) => {
  res.render("departments");
});

app.get("/departments/:name", (req, res) => {
  res.render("department-detail", {
    departmentName: req.params.name
  });
});

app.get("/recycle", (req, res) => {
  res.redirect("/reports");
});

app.get("/reports", (req, res) => {
  res.render("reports");
});

app.get("/settings", (req, res) => {
  res.render("settings");
});

app.get("/api/me", (req, res) => {
  res.json({ user: req.currentUser, isAdmin: req.currentUser && req.currentUser.role === "admin" });
});

app.get("/api/activity", requireAdmin, async (req, res) => {
  const recent = await loadActivityLogData();

  res.json({
    online: getOnlineUsers(),
    recent,
    totalRecent: recent.length,
    serverTime: new Date().toISOString()
  });
});

app.get("/api/recycle", (req, res) => {
  const items = loadRecycleItems().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const totalWeight = items.reduce((sum, item) => sum + toNumber(item.weight), 0);
  res.json({ items, totalWeight, count: items.length, latest: items[0] || null });
});

app.post("/api/recycle", requireAdmin, (req, res) => {
  const { date, type, weight } = req.body || {};
  if (!date || !type || !Number.isFinite(Number(weight))) {
    return res.status(400).json({ success: false, message: "กรุณากรอกวันที่ ประเภท และน้ำหนักให้ถูกต้อง" });
  }

  const items = loadRecycleItems();
  const item = {
    id: makeId("recycle"),
    date,
    type: String(type).trim(),
    weight: Number(weight),
    recorder: req.currentUser.username
  };
  items.push(item);
  saveRecycleItems(items);
  res.json({ success: true, item });
});

app.put("/api/recycle/:id", requireAdmin, (req, res) => {
  const id = req.params.id;
  const { date, type, weight } = req.body || {};
  const items = loadRecycleItems();
  const index = items.findIndex(item => String(item.id) === String(id));
  if (index === -1) return res.status(404).json({ success: false, message: "ไม่พบรายการรีไซเคิล" });
  if (!date || !type || !Number.isFinite(Number(weight))) {
    return res.status(400).json({ success: false, message: "กรุณากรอกวันที่ ประเภท และน้ำหนักให้ถูกต้อง" });
  }

  items[index] = {
    ...items[index],
    date,
    type: String(type).trim(),
    weight: Number(weight),
    recorder: req.currentUser.username,
    updatedAt: new Date().toISOString()
  };
  saveRecycleItems(items);
  res.json({ success: true, item: items[index] });
});

app.delete("/api/recycle/:id", requireAdmin, (req, res) => {
  const id = req.params.id;
  const items = loadRecycleItems();
  const nextItems = items.filter(item => String(item.id) !== String(id));
  if (nextItems.length === items.length) return res.status(404).json({ success: false, message: "ไม่พบรายการรีไซเคิล" });
  saveRecycleItems(nextItems);
  res.json({ success: true });
});

app.get("/api/dashboard", async (req, res) => {
  try {
    res.json(await readDashboardDataAsync());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/departments", async (req, res) => {
  try {
    res.json(await buildDepartmentSummaryData());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.get("/api/departments/:name", async (req, res) => {
  try {
    const departmentName = req.params.name;
    const employees = (await readEmployeesData()).filter(employee => employee.mainGroup === departmentName);

    res.json({
      department: departmentName,
      total: employees.length,
      joined: employees.filter(employee => employee.activityCount > 0).length,
      joinedTwo: employees.filter(employee => employee.activityCount >= 2).length,
      joinedOne: employees.filter(employee => employee.activityCount === 1).length,
      notJoined: employees.filter(employee => employee.activityCount === 0).length,
      employees
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

app.post("/api/employees/:id", requireAdmin, async (req, res) => {
  const employeeKey = String(req.params.id || "").trim();
  const activityCount = toNumber(req.body.activityCount);

  if (![0, 1, 2].includes(activityCount)) {
    return res.status(400).json({
      success: false,
      message: "activityCount ต้องเป็น 0, 1 หรือ 2"
    });
  }

  if (pool && databaseReady) {
    await saveEmployeeActivityToDb(employeeKey, activityCount);
  } else {
    const overrides = loadOverrides();
    overrides[employeeKey] = { activityCount };
    saveOverrides(overrides);
  }

  res.json({
    success: true,
    employeeKey,
    activityCount
  });
});

app.post("/api/upload-excel", requireAdmin, upload.single("excelFile"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "กรุณาเลือกไฟล์ Excel"
      });
    }

    // ทดลองอ่านไฟล์ทันที เพื่อเช็กว่าเป็น Excel ที่ระบบอ่านได้จริง
    loadWorkbook();

    // ล้างข้อมูลแก้ไขเดิม เพื่อให้ข้อมูลใหม่จาก Excel เป็นข้อมูลปัจจุบัน
    saveOverrides({});

    // ถ้ามี Neon Database ให้ import Excel เข้า Database ทันที ข้อมูลจะถาวรและทุกคนเห็นข้อมูลเดียวกัน
    if (pool) {
      await importExcelToDatabase(req.currentUser?.username || "Admin");
    }

    res.json({
      success: true,
      message: "อัปโหลดไฟล์ Excel ใหม่สำเร็จ ข้อมูลในระบบอัปเดตแล้ว"
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      success: false,
      message: "อัปโหลดไม่สำเร็จ: " + error.message
    });
  }
});

ensureDatabase().finally(() => {
  app.listen(PORT, () => {
    console.log(`KPI CSR running at http://localhost:${PORT}`);
  });
});
