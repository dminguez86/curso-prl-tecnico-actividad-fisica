"use strict";
// Curso PRL · Técnico/a de actividades físicas y entrenamiento — API + panel de administración
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { Pool } = require("pg");

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const ORIGINS = (process.env.ALLOWED_ORIGINS || "https://curso-prl-tecnico-actividad-fisica.onrender.com,https://curso-prl-oficina-housfy.onrender.com,https://curso-prl-higienista-bucodental.onrender.com,https://curso-prl-barista.onrender.com,https://curso-prl-fisioterapeuta.onrender.com").split(",").map(s => s.trim()).filter(Boolean);
if (!process.env.DATABASE_URL) console.warn("DATABASE_URL no definida");
if (ADMIN_PASSWORD.length < 4) console.warn("ADMIN_PASSWORD no definida o demasiado corta: panel deshabilitado");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "1" ? { rejectUnauthorized: false } : undefined,
  max: 5
});

// ---------- cursos (multi-curso) ----------
// Cada curso tiene su estructura (generada por src/build.py de cada curso). «taf» es el curso por defecto
// (compatibilidad con la web y los tokens anteriores, que no indican curso).
const FINALN = 15;
// Web única de cursos (repo cursos-prl-previjob): un curso por carpeta. «url» es la dirección del curso;
// «origin» es el origen CORS (compartido por todas las carpetas); «legacy» es la web antigua del curso, que se mantiene
// como origen permitido hasta que se borre en Render.
const SITE = "https://cursos-prl-previjob.onrender.com";
function mkCourse(id, name, code, meta, url, legacy) {
  const LESSONS = meta.lessons, EXAMN = meta.examN;
  const KEYS = LESSONS.flatMap((n, m) => [...Array(n).keys()].map(i => `${m}-${i}`).concat(`${m}-final`)).concat("exam");
  const maxScore = k => { if (k === "exam") return EXAMN; const [m, p] = k.split("-"); return p === "final" ? meta.finalN[+m] : meta.lessonQ[+m][+p]; };
  url = url.replace(/\/$/, "");
  const origin = new URL(url).origin;
  return { id, name, code, meta, url, origin, legacy: legacy || null, LESSONS, EXAMN, KEYS, KEYSET: new Set(KEYS), maxScore, needOf: k => (id === "qui" || id === "ast" || id === "der" || id === "rui" || id === "cae" || id === "trp" || id === "pan") && k.endsWith("-final") ? maxScore(k) : Math.ceil(maxScore(k) * 0.7), tipo: "zoom" };
}
const COURSES = {
  taf: mkCourse("taf", "Técnico/a de actividades físicas y entrenamiento", "PRL-TAF-ART19", require("./course-meta.json"), SITE + "/actividad-fisica", "https://curso-prl-tecnico-actividad-fisica.onrender.com"),
  ofi: Object.assign(mkCourse("ofi", "Personal de oficinas – Grupo Housfy", "PRL-OFI-HOUSFY", require("./courses/ofi-meta.json"), "https://curso-prl-oficina-housfy.onrender.com"), { needSign: true, puesto: "Personal de oficinas", tipo: "clientes", empresasLista: ["FINQUES FELIU, S.L.", "HOUSFY REAL ESTATE, S.L.", "HRE PROPERTY MGMT IBERIA, S.L.", "HRE GESTIO DE FINQUES, S.L.", "HIBO TECH SERVICES, S.L.", "UNIÓ CATALANA D'ADMINISTRADORS, S.L.", "FINQUES MARTINEZ, S.L.", "DESPATX OLIVARES, S.L.", "HOUSFY SERVICES, S.L.", "HRE PM GIRONA, S.L.", "SERRA EXPERIÈNCIA IMMOBILIÀRIA, S.L.U."] }),
  hbd: mkCourse("hbd", "Higienista bucodental", "PRL-HBD", require("./courses/hbd-meta.json"), SITE + "/higienista-bucodental", "https://curso-prl-higienista-bucodental.onrender.com"),
  bar: mkCourse("bar", "Barista", "PRL-BAR", require("./courses/bar-meta.json"), SITE + "/barista", "https://curso-prl-barista.onrender.com"),
  fis: Object.assign(mkCourse("fis", "Fisioterapeuta", "PRL-FIS", require("./courses/fis-meta.json"), SITE + "/fisioterapeuta", "https://curso-prl-fisioterapeuta.onrender.com"), { needSign: true, puesto: "Fisioterapeuta" }),
  cat: Object.assign(mkCourse("cat", "Personal de cátering", "PRL-CAT", require("./courses/cat-meta.json"), SITE + "/catering", "https://curso-prl-catering.onrender.com"), { needSign: true, puesto: "Personal de cátering" }),
  lim: Object.assign(mkCourse("lim", "Personal de limpieza", "PRL-LIM", require("./courses/lim-meta.json"), SITE + "/limpieza-clumtel", "https://curso-prl-personal-limpieza.onrender.com"), { needSign: true, puesto: "Personal de limpieza", empresaFija: "CLUMTEL PREMIUM, SL", tipo: "clientes", panelName: "Personal de limpieza Clumtel Premium" }),
  ofg: Object.assign(mkCourse("ofg", "Personal de oficinas", "PRL-OFG", require("./courses/ofg-meta.json"), SITE + "/oficinas", "https://curso-prl-personal-oficinas.onrender.com"), { needSign: true, puesto: "Personal de oficinas" }),
  mus: Object.assign(mkCourse("mus", "Monitor/a de música", "PRL-MUS", require("./courses/mus-meta.json"), "https://curso-prl-monitor-musica.onrender.com"), { needSign: true, puesto: "Monitor/a de música" }),
  coc: Object.assign(mkCourse("coc", "Personal de cocina", "PRL-COC", require("./courses/coc-meta.json"), SITE + "/cocina", "https://curso-prl-personal-cocina.onrender.com"), { needSign: true, puesto: "Personal de cocina" }),
  com: Object.assign(mkCourse("com", "Comercio", "PRL-COM", require("./courses/com-meta.json"), SITE + "/comercio", "https://curso-prl-comercio.onrender.com"), { needSign: true, puesto: "Personal de comercio" }),
  lmg: Object.assign(mkCourse("lmg", "Limpieza general", "PRL-LMG", require("./courses/lmg-meta.json"), SITE + "/limpieza-general", "https://curso-prl-limpieza-general.onrender.com"), { needSign: true, puesto: "Personal de limpieza", tipo: "zoom" }),
  ind: Object.assign(mkCourse("ind", "Personal de oficinas – INDIBA", "PRL-OFI-INDIBA", require("./courses/ind-meta.json"), SITE + "/oficinas-indiba"), { needSign: true, puesto: "Personal de oficinas", empresaFija: "INDIBA", tipo: "clientes" }),
  cam: Object.assign(mkCourse("cam", "Camarero/a", "PRL-CAM", require("./courses/cam-meta.json"), SITE + "/camarero"), { needSign: true, puesto: "Camarero/a", tipo: "zoom", panelName: "Camarero/a" }),
  nor: Object.assign(mkCourse("nor", "Auxiliar de Servicios – NORDESTE", "PRL-AUX-NORDESTE", require("./courses/nor-meta.json"), SITE + "/nordeste"), { needSign: true, puesto: "Auxiliar de Servicios", empresaFija: "NORDESTE SERVICIOS INTEGRALES 2003, S.L.U.", tipo: "clientes" }),
  aut: Object.assign(mkCourse("aut", "Profesor/a de autoescuela", "PRL-AUT", require("./courses/aut-meta.json"), SITE + "/profesor-autoescuela"), { needSign: true, puesto: "Profesor/a de autoescuela", tipo: "zoom", panelName: "Profesor/a de autoescuela" }),
  enf: Object.assign(mkCourse("enf", "Enfermero/a en residencia geriátrica", "PRL-ENF", require("./courses/enf-meta.json"), SITE + "/enfermero-residencia"), { needSign: true, puesto: "Enfermero/a en residencia geriátrica", tipo: "zoom", panelName: "Enfermero/a en residencia geriátrica" }),
  tca: Object.assign(mkCourse("tca", "Auxiliar de enfermería en residencia geriátrica", "PRL-TCA", require("./courses/tca-meta.json"), SITE + "/auxiliar-enfermeria-residencia"), { needSign: true, puesto: "Auxiliar de enfermería en residencia geriátrica", tipo: "zoom", panelName: "Auxiliar de enfermería en residencia geriátrica" }),
  rep: Object.assign(mkCourse("rep", "Conductor/a repartidor/a de paquetería", "PRL-REP", require("./courses/rep-meta.json"), SITE + "/repartidor-paqueteria"), { needSign: true, puesto: "Conductor/a repartidor/a de paquetería", tipo: "zoom", panelName: "Conductor/a repartidor/a de paquetería" }),
  cta: Object.assign(mkCourse("cta", "Conductor/a de transporte de alimentación", "PRL-CTA", require("./courses/cta-meta.json"), SITE + "/transporte-alimentacion"), { needSign: true, puesto: "Conductor/a de transporte de alimentación", tipo: "zoom", panelName: "Conductor/a de transporte de alimentación" }),
  qui: Object.assign(mkCourse("qui", "Productos químicos", "PRL-QUI", require("./courses/qui-meta.json"), SITE + "/productos-quimicos"), { needSign: true, puesto: "Productos químicos", tipo: "zoom", panelName: "Productos químicos" }),
  ast: Object.assign(mkCourse("ast", "Educador/a en casa de acogida – Associació Asteroide B-612", "PRL-AST", require("./courses/ast-meta.json"), SITE + "/educador-asteroide"), { needSign: true, puesto: "Educador/a en casa de acogida", empresaFija: "ASSOCIACIÓ ASTEROIDE B-612", tipo: "clientes", panelName: "Educador/a en casa de acogida · Asteroide B-612" }),
  der: Object.assign(mkCourse("der", "Derecho y responsabilidades en PRL", "PRL-DER", require("./courses/der-meta.json"), SITE + "/derecho-responsabilidades-prl"), { needSign: false, puesto: "Técnico/a de prevención · Derecho y responsabilidades en PRL", tipo: "internos", panelName: "Derecho y responsabilidades en PRL" }),
  rui: Object.assign(mkCourse("rui", "El ruido en el trabajo: evaluación, medición y control", "PRL-RUI", require("./courses/rui-meta.json"), SITE + "/ruido-prl"), { needSign: false, puesto: "Técnico/a de prevención · El ruido en el trabajo", tipo: "internos", panelName: "El ruido en el trabajo" }),
  cae: Object.assign(mkCourse("cae", "Coordinación de actividades empresariales (CAE)", "PRL-CAE", require("./courses/cae-meta.json"), SITE + "/coordinacion-actividades-empresariales"), { needSign: false, puesto: "Técnico/a de prevención · Coordinación de actividades empresariales (CAE)", tipo: "internos", panelName: "Coordinación de actividades empresariales (CAE)" }),
  ilu: Object.assign(mkCourse("ilu", "Estrategia de medición higiénica de iluminación", "PRL-ILU", require("./courses/ilu-meta.json"), SITE + "/medicion-iluminacion"), { needSign: false, puesto: "Técnico/a de prevención · Estrategia de medición higiénica de iluminación", tipo: "internos", panelName: "Estrategia de medición higiénica de iluminación" }),
  trp: Object.assign(mkCourse("trp", "Transportista", "PRL-TRP", require("./courses/trp-meta.json"), SITE + "/transportista"), { needSign: true, puesto: "Transportista (conductor/a de camión de mercancías)", tipo: "zoom", panelName: "Transportista" }),
  pan: Object.assign(mkCourse("pan", "Personal de panadería", "PRL-PAN", require("./courses/pan-meta.json"), SITE + "/panaderia"), { needSign: true, puesto: "Personal de panadería (obrador y venta en tienda)", tipo: "zoom", panelName: "Personal de panadería" })
};
// Las webs de cada curso siempre son orígenes permitidos (además de ALLOWED_ORIGINS)
for (const c of Object.values(COURSES)) for (const o of [c.origin, c.legacy]) if (o && !ORIGINS.includes(o)) ORIGINS.push(o);
const DEFAULT_COURSE = "taf";
// Títulos de los apartados de cada curso (para el informe del panel): meta.lt o courses/<id>-lt.json
for (const C of Object.values(COURSES)) if (!C.meta.lt) { try { C.meta = { ...C.meta, lt: require(`./courses/${C.id}-lt.json`) }; } catch (e) { } }
function loadCertMeta(id) {
  try {
    const j = require(`./courses/${id}-cert.json`);
    return { accionFormativa: j.accion_formativa || null, horas: j.horas != null ? String(j.horas) : null, contenidos: Array.isArray(j.contenidos) ? j.contenidos : null, empresas: j.empresas || null, internoTecnicos: !!j.interno_tecnicos };
  } catch (e) { return null; }
}
for (const C of Object.values(COURSES)) C.certificado = loadCertMeta(C.id);
// Cursos sin alumnos en esta API (solo web) que salen en «Mis cursos» del panel. Para añadir un curso nuevo con API,
// basta con registrarlo en COURSES; las claves de revisión van en la variable de entorno REVISION_TOKENS (JSON {"id":"clave"}).
// Un curso con activo:false se mantiene registrado (la web sigue publicada) pero no aparece en el panel.
// tipo: "clientes" | "zoom" agrupa el curso en el panel (CURSOS CLIENTES o CURSOS ZOOM). Por defecto es "zoom".
const EXTRA_COURSES = [
  { id: "prses", name: "PRSES · Seguridad en estanterías metálicas", code: "PRSES", url: "https://curso-estanterias-prses.onrender.com", admin: null, activo: false },
  { id: "ruido", name: "El ruido en el trabajo", code: "RUIDO", url: "https://curso-ruido-prl.onrender.com", admin: null, activo: false }
];
let REVISION_TOKENS = {};
try { REVISION_TOKENS = JSON.parse(process.env.REVISION_TOKENS || "{}"); } catch (e) { console.warn("REVISION_TOKENS no es un JSON válido"); }
// Claves de revisión de cursos nuevos que aún no están en la variable de entorno (la variable manda si existe).
REVISION_TOKENS = Object.assign({ rui: "504715264b0573546dc92765", cae: "6ec576d467fa8a09996e9894", ilu: "c24fafd1f81ac404c9394ef7" , trp: "8ea8cefe3cd89c0e1ceda31b", pan: "354f614b2c089c72d04820f5" }, REVISION_TOKENS);
const courseId = v => (typeof v === "string" && Object.prototype.hasOwnProperty.call(COURSES, v)) ? v : null;
const courseTipo = c => c && (c.tipo === "clientes" || c.tipo === "internos") ? c.tipo : "zoom";
// Nombre visible solo en el panel (lista, selector e informe). El name canónico se mantiene para certificados, firmas y correos.
const coursePanelName = C => (C && C.panelName) || (C && C.name) || null;
// Curso de la petición: cabecera X-Course, ?course= o body.course; si no, el curso de la web de origen; si no, «taf».
function reqCourse(req) {
  const o = req.get("origin");
  // Solo sirve si el origen es de un único curso (las carpetas de la web única comparten origen y envían X-Course).
  const cand = o ? Object.values(COURSES).filter(c => c.origin === o || c.legacy === o) : [];
  const byOrigin = cand.length === 1 ? cand[0] : null;
  return courseId(req.get("x-course")) || courseId(req.query && req.query.course) || courseId(req.body && req.body.course) || (byOrigin && byOrigin.id) || DEFAULT_COURSE;
}

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS workers(
    dni varchar(9) PRIMARY KEY,
    name varchar(80) NOT NULL,
    company varchar(80) NOT NULL,
    email varchar(100) NOT NULL,
    pin_hash text NOT NULL,
    consent_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_login timestamptz)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS progress(
    dni varchar(9) PRIMARY KEY REFERENCES workers(dni) ON DELETE CASCADE,
    data jsonb NOT NULL DEFAULT '{}',
    pct int NOT NULL DEFAULT 0,
    exam_ok int, exam_n int,
    passed boolean NOT NULL DEFAULT false,
    passed_at date,
    updated_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`ALTER TABLE progress ADD COLUMN IF NOT EXISTS time_sec int NOT NULL DEFAULT 0`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sessions(
    id bigserial PRIMARY KEY,
    dni varchar(9) NOT NULL REFERENCES workers(dni) ON DELETE CASCADE,
    at timestamptz NOT NULL DEFAULT now(),
    kind varchar(12) NOT NULL,
    ip text, user_agent text)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS sessions_dni_at ON sessions(dni, at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS workers_company ON workers(lower(company))`);
  await migrateMultiCourse();
  // Alta por carga del cliente: el trabajador debe aceptar la protección de datos y elegir su PIN en el primer acceso
  await pool.query(`ALTER TABLE workers ALTER COLUMN consent_at DROP NOT NULL`);
  await pool.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS must_change_pin boolean NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS origen varchar(20)`);
  // Firma del trabajador: entrega de información (art. 18 LPRL) y consentimiento/renuncia a la vigilancia de la salud (art. 22 LPRL)
  await pool.query(`CREATE TABLE IF NOT EXISTS firmas(
    course varchar(16) NOT NULL, dni varchar(9) NOT NULL,
    medical boolean NOT NULL, centro varchar(120), localidad varchar(80),
    signature text NOT NULL, signed_at timestamptz NOT NULL DEFAULT now(), ip text, user_agent text,
    PRIMARY KEY(course, dni), FOREIGN KEY(course, dni) REFERENCES workers(course, dni) ON DELETE CASCADE)`);
  // Estado del certificado de aprovechamiento (quién lo marcó y cuándo). Solo ADD COLUMN, no se tocan filas existentes.
  await pool.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS cert_at timestamptz`);
  await pool.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS cert_origen varchar(16)`);
  try { await initJuegos(); } catch (e) { console.error("initJuegos", e); }
  try { await initEstadoCursos(); } catch (e) { console.error("initEstadoCursos", e); }
}
const firmaOf = async (course, dni) => { const r = await pool.query("SELECT medical, signed_at FROM firmas WHERE course=$1 AND dni=$2", [course, dni]); return r.rows[0] ? { at: r.rows[0].signed_at, medical: r.rows[0].medical } : null; };
// Migración multi-curso (idempotente, en una transacción): añade la columna «course» (por defecto 'taf', así
// todos los datos existentes quedan en el curso de actividad física sin cambiar ningún valor) y pasa las claves
// a (course, dni) para que una misma persona pueda estar en varios cursos.
async function migrateMultiCourse() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("LOCK TABLE workers, progress, sessions IN ACCESS EXCLUSIVE MODE");
    for (const t of ["workers", "progress", "sessions"]) await c.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS course varchar(16) NOT NULL DEFAULT 'taf'`);
    const pk = await c.query(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid='workers'::regclass AND contype='p'`);
    if (!pk.rows[0] || pk.rows[0].d !== "PRIMARY KEY (course, dni)") {
      const fks = await c.query(`SELECT conrelid::regclass::text t, conname FROM pg_constraint WHERE contype='f' AND confrelid='workers'::regclass`);
      for (const f of fks.rows) await c.query(`ALTER TABLE ${f.t} DROP CONSTRAINT "${f.conname}"`);
      for (const t of ["progress", "workers"]) {
        const p = await c.query(`SELECT conname FROM pg_constraint WHERE conrelid=$1::regclass AND contype='p'`, [t]);
        if (p.rows[0]) await c.query(`ALTER TABLE ${t} DROP CONSTRAINT "${p.rows[0].conname}"`);
      }
      await c.query("ALTER TABLE workers ADD PRIMARY KEY (course, dni)");
      await c.query("ALTER TABLE progress ADD PRIMARY KEY (course, dni)");
      await c.query("ALTER TABLE progress ADD CONSTRAINT progress_worker_fk FOREIGN KEY (course, dni) REFERENCES workers(course, dni) ON DELETE CASCADE");
      await c.query("ALTER TABLE sessions ADD CONSTRAINT sessions_worker_fk FOREIGN KEY (course, dni) REFERENCES workers(course, dni) ON DELETE CASCADE");
      console.log("Migración multi-curso aplicada");
    }
    await c.query("CREATE INDEX IF NOT EXISTS sessions_course_dni_at ON sessions(course, dni, at DESC)");
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}

// ---------- validación ----------
const LET = "TRWAGMYFPDXBNJZSQVHLCKE";
const normDni = s => String(s || "").toUpperCase().replace(/[\s.-]/g, "");
function validDni(s) {
  const m = s.match(/^([XYZ]|\d)(\d{7})([A-Z])$/);
  if (!m) return false;
  const n = +(("XYZ".indexOf(m[1]) >= 0 ? "XYZ".indexOf(m[1]) : m[1]) + m[2]);
  return LET[n % 23] === m[3];
}
const clean = (s, max) => String(s ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().replace(/\s+/g, " ").slice(0, max);
const validMail = s => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 100;
const validPin = p => typeof p === "string" && p.length >= 4 && p.length <= 40;
const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));

// Sanea el progreso recibido y lo fusiona con el guardado (nunca se pierde avance entre dispositivos)
function sanitize(C, d) {
  const { KEYSET, EXAMN, maxScore, needOf } = C;
  const o = { done: {}, scores: {}, exam: null, last: "home", timeSec: 0, timeByKey: {}, attempts: {} };
  if (!d || typeof d !== "object") return o;
  if (d.scores && typeof d.scores === "object") for (const k of Object.keys(d.scores)) {
    const v = d.scores[k];
    if (KEYSET.has(k) && k !== "exam" && Number.isInteger(v) && v >= 0) o.scores[k] = Math.min(v, maxScore(k));
  }
  // una lección/test solo cuenta como aprobado si su nota alcanza el umbral
  if (d.done && typeof d.done === "object") for (const k of Object.keys(d.done)) if (KEYSET.has(k) && k !== "exam" && d.done[k] && (needOf(k) === 0 || (o.scores[k] ?? -1) >= needOf(k))) o.done[k] = 1;
  const e = d.exam;
  if (e && Number.isInteger(e.ok) && Number.isInteger(e.n) && e.n > 0 && e.n <= EXAMN && e.ok >= 0 && e.ok <= e.n) {
    o.exam = { ok: e.ok, n: e.n, pass: e.ok >= Math.ceil(e.n * 0.7), date: isDate(e.date) ? e.date : null };
    if (o.exam.pass && !o.exam.date) o.exam.date = new Date().toISOString().slice(0, 10);
  }
  if (!o.exam || !o.exam.pass) delete o.done.exam;
  if (Number.isFinite(d.timeSec) && d.timeSec > 0) o.timeSec = Math.min(Math.floor(d.timeSec), 10 * 365 * 86400);
  for (const [f, cap] of [["timeByKey", 10 * 365 * 86400], ["attempts", 100000]]) if (d[f] && typeof d[f] === "object") for (const k of Object.keys(d[f])) {
    const v = d[f][k]; if (KEYSET.has(k) && Number.isFinite(v) && v > 0) o[f][k] = Math.min(Math.floor(v), cap);
  }
  if (typeof d.last === "string" && (d.last === "home" || ["exam", "account"].includes(d.last) || KEYSET.has(d.last))) o.last = d.last;
  return o;
}
function merge(a, b) { // a = servidor, b = cliente
  const o = { done: { ...a.done, ...b.done }, scores: { ...a.scores }, exam: a.exam, last: b.last || a.last, timeSec: Math.max(a.timeSec || 0, b.timeSec || 0), timeByKey: { ...(a.timeByKey || {}) }, attempts: { ...(a.attempts || {}) } };
  for (const f of ["timeByKey", "attempts"]) for (const k of Object.keys(b[f] || {})) o[f][k] = Math.max(o[f][k] || 0, b[f][k]);
  for (const k of Object.keys(b.scores)) o.scores[k] = Math.max(o.scores[k] ?? 0, b.scores[k]);
  const ea = a.exam, eb = b.exam;
  if (!ea) o.exam = eb;
  else if (eb) {
    const pass = ea.pass || eb.pass;
    const best = eb.ok > ea.ok ? eb : ea;
    const pdates = [ea, eb].filter(x => x.pass && x.date).map(x => x.date).sort();
    o.exam = { ok: best.ok, n: best.n, pass, date: pass ? (pdates[0] || best.date) : best.date };
  }
  if (o.exam && o.exam.pass) o.done.exam = 1;
  return o;
}
const DUMMY = bcrypt.hashSync("x-no-user-x", 10);
// Avance secuencial: descarta notas y aprobados de hitos cuyo anterior no está aprobado
function enforce(C, d) {
  const { KEYS } = C;
  const out = { done: {}, scores: {}, exam: null, last: d.last, timeSec: d.timeSec || 0, timeByKey: d.timeByKey || {}, attempts: d.attempts || {} }, dropped = [];
  if (d.exam && d.exam.pass) {
    for (const k of KEYS) {
      out.done[k] = 1;
      if (k !== "exam" && d.scores[k] != null) out.scores[k] = d.scores[k];
    }
    out.exam = d.exam;
    return { data: out, dropped: [] };
  }
  for (let i = 0; i < KEYS.length; i++) {
    const k = KEYS[i], open = i === 0 || !!out.done[KEYS[i - 1]];
    if (k === "exam") {
      if (d.exam) { if (open) { out.exam = d.exam; if (d.exam.pass) out.done.exam = 1; } else dropped.push("exam"); }
      continue;
    }
    if (d.scores[k] != null || d.done[k]) {
      if (open) { if (d.scores[k] != null) out.scores[k] = d.scores[k]; if (d.done[k]) out.done[k] = 1; } else dropped.push(k);
    }
  }
  return { data: out, dropped };
}
const pctOf = (C, d) => Math.round(C.KEYS.filter(k => d.done[k]).length / C.KEYS.length * 100);


// ---------- Juegos (p. ej. Genially) con código de desbloqueo ----------
// Un apartado puede llevar un juego. El código se guarda SOLO aquí (tabla «juegos»), nunca en el JS del navegador.
// Hasta que el alumno lo acierta (tabla «juegos_ok», por alumno) el servidor no admite la nota ni el aprobado del test de ese apartado
// (y, por el avance secuencial, nada de lo posterior). No altera a quien ya había aprobado ese test antes de que existiera el juego.
// Semilla opcional con la variable JUEGOS_CODES = {"ofg":{"0-0":"CODIGO"}} (solo se inserta si aún no existe; después manda el panel).
let GATES = {}; // curso -> { clave: true }
const normCode = s => String(s ?? "").normalize("NFC").replace(/\s+/g, "").toLowerCase().slice(0, 60);
const codeEq = (a, b) => { const x = crypto.createHash("sha256").update(normCode(a)).digest(), y = crypto.createHash("sha256").update(normCode(b)).digest(); return crypto.timingSafeEqual(x, y); };
async function loadGates() { const r = await pool.query("SELECT course, key FROM juegos"); GATES = {}; for (const x of r.rows) (GATES[x.course] = GATES[x.course] || {})[x.key] = true; }
async function initJuegos() {
  await pool.query(`CREATE TABLE IF NOT EXISTS juegos(course varchar(16) NOT NULL, key varchar(16) NOT NULL, code text NOT NULL, titulo varchar(80), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(course, key))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS juegos_ok(course varchar(16) NOT NULL, dni varchar(9) NOT NULL, key varchar(16) NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(course, dni, key), FOREIGN KEY(course, dni) REFERENCES workers(course, dni) ON DELETE CASCADE)`);
  try {
    const seed = JSON.parse(process.env.JUEGOS_CODES || "{}");
    for (const [c, keys] of Object.entries(seed)) for (const [k, code] of Object.entries(keys || {})) {
      if (COURSES[c] && COURSES[c].KEYSET.has(k) && k !== "exam" && normCode(code)) await pool.query("INSERT INTO juegos(course,key,code) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [c, k, String(code).trim().slice(0, 60)]);
    }
  } catch (e) { console.warn("JUEGOS_CODES no es un JSON válido"); }
  // Juegos eliminados del curso ofi (Housfy) el 21/12/2026: 0-0 (¿derecho u obligación?) y 11-0 (¿CO₂ o polvo?)
  await pool.query("DELETE FROM juegos WHERE course='ofi' AND key IN ('0-0','11-0')");
  await loadGates();
}
const gated = (C, k) => !!(GATES[C.id] && GATES[C.id][k]);
const unlockedOf = async (db, course, dni) => { const r = await db.query("SELECT key FROM juegos_ok WHERE course=$1 AND dni=$2", [course, dni]); return Object.fromEntries(r.rows.map(x => [x.key, 1])); };
// Quita del progreso entrante la nota/aprobado de los apartados con juego aún sin superar (salvo lo ya aprobado antes)
function stripGated(C, inc, prev, unl) {
  for (const k of Object.keys(GATES[C.id] || {})) if (!unl[k] && !prev.done[k]) { delete inc.scores[k]; delete inc.done[k]; }
}
const withJuegos = (data, unl) => ({ ...data, juegos: unl });

// ---------- tokens firmados (HMAC) ----------
const b64 = s => Buffer.from(s).toString("base64url");
function sign(payload, hours) {
  const body = b64(JSON.stringify({ ...payload, exp: Date.now() + hours * 3600e3 }));
  return body + "." + crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
}
function verify(tok) {
  if (typeof tok !== "string" || !tok.includes(".")) return null;
  const [body, sig] = tok.split(".");
  const exp = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url").toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}
const bearer = req => (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
function needUser(req, res, next) { const p = verify(bearer(req)); if (!p || p.t !== "u") return res.status(401).json({ error: "Sesión caducada. Vuelve a acceder." }); req.dni = p.dni; req.course = courseId(p.c) || DEFAULT_COURSE; req.C = COURSES[req.course]; next(); }
function needAdmin(req, res, next) { const p = verify(bearer(req)); if (!p || p.t !== "a") return res.status(401).json({ error: "No autorizado" }); next(); }

// ---------- app ----------
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  if (req.get("x-forwarded-proto") === "http") return res.redirect(301, "https://" + req.get("host") + req.originalUrl);
  res.set({ "Strict-Transport-Security": "max-age=31536000", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" });
  const o = req.get("origin");
  if (o && ORIGINS.includes(o)) res.set({ "Access-Control-Allow-Origin": o, "Vary": "Origin", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Course, X-Revision", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS", "Access-Control-Max-Age": "600" });
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
const jsonSmall = express.json({ limit: "64kb" }), jsonSign = express.json({ limit: "600kb" });
const jsonCarga = express.json({ limit: "400kb" });
app.use("/api", (req, res, next) => (req.path === "/firma" ? jsonSign : req.path.startsWith("/cliente/trabajadores/") ? jsonCarga : jsonSmall)(req, res, next));
app.use("/api", (req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

const loginLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiados intentos. Espera 15 minutos." } });
const adminLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 5, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiados intentos. Espera 15 minutos." } });
const registerLimiter = rateLimit({ windowMs: 60 * 60e3, limit: 20, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiadas altas desde esta conexión. Inténtalo más tarde." } });
const apiLimiter = rateLimit({ windowMs: 60e3, limit: 120, standardHeaders: "draft-7", legacyHeaders: false });
app.use("/api", apiLimiter);

const userOut = r => ({ name: r.name, dni: r.dni, company: r.company, email: r.email, created: r.created_at, consent: r.consent_at });
async function loadProgress(C, dni) {
  const r = await pool.query("SELECT data FROM progress WHERE course=$1 AND dni=$2", [C.id, dni]);
  return withJuegos(enforce(C, sanitize(C, r.rows[0] ? r.rows[0].data : {})).data, await unlockedOf(pool, C.id, dni));
}
const PROG_UPSERT = `INSERT INTO progress(course,dni,data,pct,exam_ok,exam_n,passed,passed_at,time_sec,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
    ON CONFLICT(course,dni) DO UPDATE SET data=$3,pct=$4,exam_ok=$5,exam_n=$6,passed=$7,passed_at=$8,time_sec=$9,updated_at=now()`;
const progArgs = (C, dni, data) => { const e = data.exam; return [C.id, dni, data, pctOf(C, data), e ? e.ok : null, e ? e.n : null, !!(e && e.pass), e && e.pass ? e.date : null, data.timeSec || 0]; };
async function storeProgress(C, dni, data) { await pool.query(PROG_UPSERT, progArgs(C, dni, data)); }
// Registro de conexiones (evidencia de formación): fecha, IP y navegador. Máx. 500 por trabajador.
const clientIp = req => clean(String(req.get("x-forwarded-for") || "").split(",")[0] || req.ip || "", 45) || null;
async function logConn(req, course, dni, kind) {
  try {
    await pool.query("INSERT INTO sessions(course,dni,kind,ip,user_agent) VALUES($1,$2,$3,$4,$5)", [course, dni, kind, clientIp(req), clean(req.get("user-agent"), 200) || null]);
    await pool.query("DELETE FROM sessions WHERE course=$1 AND dni=$2 AND id NOT IN (SELECT id FROM sessions WHERE course=$1 AND dni=$2 ORDER BY at DESC LIMIT 500)", [course, dni]);
  } catch (e) { console.error("logConn", e.message); }
}
const wrap = fn => (req, res) => fn(req, res).catch(err => { console.error(err); res.status(500).json({ error: "Error del servidor. Inténtalo de nuevo." }); });

app.get("/api/health", wrap(async (req, res) => { await pool.query("SELECT 1"); res.json({ ok: true }); }));

app.post("/api/register", registerLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 80), dni = normDni(b.dni), email = clean(b.email, 100).toLowerCase();
  const C = COURSES[reqCourse(req)];
  const company = C.empresaFija || clean(b.company, 80);
  const bad = [];
  if (name.length < 5 || !name.includes(" ")) bad.push("nombre y apellidos");
  if (!validDni(dni)) bad.push("DNI/NIE válido");
  if (company.length < 2) bad.push("empresa");
  if (!validMail(email)) bad.push("correo válido");
  if (!validPin(b.pin)) bad.push("PIN o contraseña (4 a 40 caracteres)");
  if (b.consent !== true) bad.push("aceptar la información de protección de datos");
  if (bad.length) return res.status(400).json({ error: "Revisa: " + bad.join(", ") + "." });
  const hash = await bcrypt.hash(b.pin, 10);
  const r = await pool.query(`INSERT INTO workers(course,dni,name,company,email,pin_hash,consent_at,last_login) VALUES($1,$2,$3,$4,$5,$6,now(),now()) ON CONFLICT(course,dni) DO NOTHING RETURNING *`, [C.id, dni, name, company, email, hash]);
  if (!r.rows[0]) return res.status(409).json({ error: "Ya existe una persona dada de alta con este DNI/NIE. Usa «Acceder»." });
  const inc = sanitize(C, b.progress); if (C.needSign) { inc.exam = null; delete inc.done.exam; }
  stripGated(C, inc, sanitize(C, {}), {});
  const data = enforce(C, merge(sanitize(C, {}), inc)).data;
  await storeProgress(C, dni, data);
  await logConn(req, C.id, dni, "alta");
  res.status(201).json({ token: sign({ t: "u", dni, c: C.id }, 24 * 30), user: { ...userOut(r.rows[0]), firma: null }, progress: withJuegos(data, {}) });
}));

app.post("/api/login", loginLimiter, wrap(async (req, res) => {
  const b = req.body || {}, dni = normDni(b.dni);
  if (!validDni(dni) || typeof b.pin !== "string" || b.pin.length > 40) return res.status(400).json({ error: "DNI/NIE o PIN incorrectos." });
  const C = COURSES[reqCourse(req)];
  const r = await pool.query("SELECT * FROM workers WHERE course=$1 AND dni=$2", [C.id, dni]);
  const ok = r.rows[0] ? await bcrypt.compare(b.pin, r.rows[0].pin_hash) : (await bcrypt.compare(b.pin, DUMMY), false);
  if (!ok) return res.status(401).json({ error: "DNI/NIE o PIN incorrectos." });
  // Alta por carga del cliente: primer acceso pendiente (aceptar protección de datos y elegir PIN). Aún no se da sesión.
  if (r.rows[0].must_change_pin) return res.json({ setup: true, setupToken: sign({ t: "s", dni, c: C.id }, 1), user: { name: r.rows[0].name, dni, company: r.rows[0].company } });
  await pool.query("UPDATE workers SET last_login=now() WHERE course=$1 AND dni=$2", [C.id, dni]);
  await logConn(req, C.id, dni, "login");
  res.json({ token: sign({ t: "u", dni, c: C.id }, 24 * 30), user: { ...userOut(r.rows[0]), firma: await firmaOf(C.id, dni) }, progress: await loadProgress(C, dni) });
}));

const setupLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 20, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiados intentos. Espera 15 minutos." } });
app.post("/api/setup", setupLimiter, wrap(async (req, res) => {
  const b = req.body || {}, p = verify(b.setupToken);
  if (!p || p.t !== "s" || !courseId(p.c)) return res.status(401).json({ error: "El paso ha caducado. Vuelve a acceder con tu DNI/NIE y el PIN inicial." });
  const C = COURSES[p.c];
  if (b.consent !== true) return res.status(400).json({ error: "Debes aceptar la información de protección de datos." });
  if (!validPin(b.pin)) return res.status(400).json({ error: "El PIN debe tener entre 4 y 40 caracteres." });
  const cur = await pool.query("SELECT pin_hash, must_change_pin FROM workers WHERE course=$1 AND dni=$2", [C.id, p.dni]);
  if (!cur.rows[0]) return res.status(401).json({ error: "Usuario no encontrado." });
  if (!cur.rows[0].must_change_pin) return res.status(409).json({ error: "Este paso ya está completado. Accede con tu DNI/NIE y tu PIN." });
  if (await bcrypt.compare(b.pin, cur.rows[0].pin_hash)) return res.status(400).json({ error: "Elige un PIN distinto del PIN inicial." });
  const hash = await bcrypt.hash(b.pin, 10);
  const r = await pool.query("UPDATE workers SET pin_hash=$3, consent_at=now(), must_change_pin=false, last_login=now() WHERE course=$1 AND dni=$2 AND must_change_pin RETURNING *", [C.id, p.dni, hash]);
  if (!r.rows[0]) return res.status(409).json({ error: "Este paso ya está completado. Accede con tu DNI/NIE y tu PIN." });
  await logConn(req, C.id, p.dni, "login");
  res.json({ token: sign({ t: "u", dni: p.dni, c: C.id }, 24 * 30), user: { ...userOut(r.rows[0]), firma: await firmaOf(C.id, p.dni) }, progress: await loadProgress(C, p.dni) });
}));

app.get("/api/me", needUser, wrap(async (req, res) => {
  const r = await pool.query("SELECT * FROM workers WHERE course=$1 AND dni=$2", [req.course, req.dni]);
  if (!r.rows[0]) return res.status(401).json({ error: "Usuario no encontrado." });
  res.json({ user: { ...userOut(r.rows[0]), firma: await firmaOf(req.course, req.dni) }, progress: await loadProgress(req.C, req.dni) });
}));

const sessionLimiter = rateLimit({ windowMs: 60 * 60e3, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/session", sessionLimiter, needUser, wrap(async (req, res) => {
  const w = await pool.query("UPDATE workers SET last_login=now() WHERE course=$1 AND dni=$2 RETURNING 1", [req.course, req.dni]);
  if (!w.rows[0]) return res.status(401).json({ error: "Usuario no encontrado." });
  await logConn(req, req.course, req.dni, "sesion");
  res.json({ ok: true });
}));

app.put("/api/progress", needUser, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const C = req.C;
    const r = await client.query("SELECT data FROM progress WHERE course=$1 AND dni=$2 FOR UPDATE", [C.id, req.dni]);
    const w = await client.query("SELECT 1 FROM workers WHERE course=$1 AND dni=$2", [C.id, req.dni]);
    if (!w.rows[0]) { await client.query("ROLLBACK"); return res.status(401).json({ error: "Usuario no encontrado." }); }
    const prev = enforce(C, sanitize(C, r.rows[0] ? r.rows[0].data : {})).data;
    const inc = sanitize(C, req.body && req.body.progress);
    // En los cursos con firma, el examen final solo se admite si el trabajador ha firmado antes
    if (C.needSign && inc.exam && !(await client.query("SELECT 1 FROM firmas WHERE course=$1 AND dni=$2", [C.id, req.dni])).rows[0]) { inc.exam = null; delete inc.done.exam; }
    const unl = await unlockedOf(client, C.id, req.dni);
    stripGated(C, inc, prev, unl);
    const { data, dropped } = enforce(C, merge(prev, inc));
    await client.query(PROG_UPSERT, progArgs(C, req.dni, data));
    await client.query("COMMIT");
    if (dropped.length) return res.status(409).json({ error: "Avance no permitido: hay que aprobar antes lo anterior.", rejected: dropped, progress: withJuegos(data, unl) });
    res.json({ progress: withJuegos(data, unl) });
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
}));


// Código del juego de un apartado (alumno). Solo el servidor conoce el código.
const juegoLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 25, standardHeaders: "draft-7", legacyHeaders: false, keyGenerator: req => "j:" + req.course + ":" + req.dni, validate: false, message: { error: "Demasiados intentos. Espera unos minutos." } });
app.post("/api/juego", needUser, juegoLimiter, wrap(async (req, res) => {
  const k = clean(req.body && req.body.key, 16);
  const r = await pool.query("SELECT code FROM juegos WHERE course=$1 AND key=$2", [req.course, k]);
  if (!r.rows[0]) return res.status(404).json({ error: "Este apartado no tiene juego configurado." });
  if (!codeEq(req.body && req.body.code, r.rows[0].code)) return res.status(400).json({ ok: false, error: "Código incorrecto. Revisa que lo has copiado bien del juego." });
  await pool.query("INSERT INTO juegos_ok(course,dni,key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [req.course, req.dni, k]);
  res.json({ ok: true, progress: await loadProgress(req.C, req.dni) });
}));
// Modo revisión: solo comprueba el código (no guarda nada). Exige el token de revisión del curso.
const juegoRevLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 40, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiados intentos. Espera unos minutos." } });
app.post("/api/juego/revision", juegoRevLimiter, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)], tok = REVISION_TOKENS[C.id], got = String(req.get("x-revision") || "");
  const ok = tok && got.length === tok.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(tok));
  if (!ok) return res.status(401).json({ error: "No autorizado" });
  const r = await pool.query("SELECT code FROM juegos WHERE course=$1 AND key=$2", [C.id, clean(req.body && req.body.key, 16)]);
  if (!r.rows[0]) return res.status(404).json({ error: "Este apartado no tiene juego configurado." });
  if (!codeEq(req.body && req.body.code, r.rows[0].code)) return res.status(400).json({ ok: false, error: "Código incorrecto." });
  res.json({ ok: true });
}));
// Estado visual «Activo/Inactivo» de cada curso en el panel (tabla «cursos_estado»). SOLO es visual: no bloquea altas
// ni cambia nada de lo que ve el alumno. Si un curso no tiene fila, se considera inactivo. La semilla inicial
// (mus, bar, ofi, ind) solo se inserta una vez (ON CONFLICT DO NOTHING): después manda lo que David marque en el panel.
const ESTADO_INICIAL_ACTIVOS = ["mus", "bar", "ofi", "ind"];
async function initEstadoCursos() {
  await pool.query(`CREATE TABLE IF NOT EXISTS cursos_estado(course varchar(16) PRIMARY KEY, activo boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query("CREATE TABLE IF NOT EXISTS cursos_estado_semilla(id varchar(32) PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())");
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const s = await db.query("INSERT INTO cursos_estado_semilla(id) VALUES('activos-inicial') ON CONFLICT DO NOTHING RETURNING id");
    if (s.rowCount) for (const c of ESTADO_INICIAL_ACTIVOS) if (COURSES[c]) await db.query("INSERT INTO cursos_estado(course,activo) VALUES($1,true) ON CONFLICT DO NOTHING", [c]);
    await db.query("COMMIT");
  } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; } finally { db.release(); }
}
async function estadoCursos() {
  const r = await pool.query("SELECT course FROM cursos_estado WHERE activo");
  const set = new Set(r.rows.map(x => x.course));
  return id => set.has(id);
}
// Administración de los códigos (panel)
app.get("/api/admin/juegos", needAdmin, wrap(async (req, res) => {
  const r = await pool.query("SELECT j.course, j.key, j.code, j.titulo, j.updated_at, (SELECT count(*)::int FROM juegos_ok o WHERE o.course=j.course AND o.key=j.key) AS superado FROM juegos j ORDER BY j.course, j.key");
  res.json({ juegos: r.rows.map(x => ({ ...x, curso: COURSES[x.course] ? COURSES[x.course].name : x.course })), cursos: Object.values(COURSES).map(C => ({ id: C.id, name: C.name })) });
}));
app.put("/api/admin/juegos", needAdmin, wrap(async (req, res) => {
  const b = req.body || {}, c = clean(b.course, 16), k = clean(b.key, 16), code = String(b.code ?? "").trim().slice(0, 60);
  if (!COURSES[c] || !COURSES[c].KEYSET.has(k) || k === "exam") return res.status(400).json({ error: "Curso o apartado no válido (formato «0-0» = lección 0, apartado 1)." });
  if (!normCode(code)) return res.status(400).json({ error: "Indica el código." });
  await pool.query("INSERT INTO juegos(course,key,code,titulo,updated_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT(course,key) DO UPDATE SET code=$3, titulo=$4, updated_at=now()", [c, k, code, clean(b.titulo, 80) || null]);
  await loadGates();
  res.json({ ok: true });
}));
app.delete("/api/admin/juegos", needAdmin, wrap(async (req, res) => {
  await pool.query("DELETE FROM juegos WHERE course=$1 AND key=$2", [clean(req.query.course, 16), clean(req.query.key, 16)]);
  await loadGates();
  res.json({ ok: true });
}));

// Firma del trabajador antes del examen final (una sola vez)
const signLimiter = rateLimit({ windowMs: 60 * 60e3, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/firma", signLimiter, needUser, wrap(async (req, res) => {
  const b = req.body || {};
  if (!req.C.needSign) return res.status(400).json({ error: "Este curso no requiere firma." });
  const sig = typeof b.signature === "string" ? b.signature : "";
  const m = sig.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  const buf = m ? Buffer.from(m[1], "base64") : null;
  const centro = clean(b.centro, 120), localidad = clean(b.localidad, 80);
  const bad = [];
  if (b.info !== true) bad.push("confirmar que has recibido la información");
  if (typeof b.medical !== "boolean") bad.push("indicar si autorizas o no la revisión médica");
  if (centro.length < 3) bad.push("centro de trabajo");
  if (localidad.length < 2) bad.push("localidad");
  if (!buf || buf.length < 200 || buf.length > 400000 || buf.readUInt32BE(0) !== 0x89504e47) bad.push("firma");
  if (bad.length) return res.status(400).json({ error: "Revisa: " + bad.join(", ") + "." });
  const w = await pool.query("SELECT 1 FROM workers WHERE course=$1 AND dni=$2", [req.course, req.dni]);
  if (!w.rows[0]) return res.status(401).json({ error: "Usuario no encontrado." });
  const r = await pool.query(`INSERT INTO firmas(course,dni,medical,centro,localidad,signature,ip,user_agent) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(course,dni) DO NOTHING RETURNING medical, signed_at`,
    [req.course, req.dni, b.medical, centro, localidad, sig, clientIp(req), clean(req.get("user-agent"), 200) || null]);
  res.json({ firma: await firmaOf(req.course, req.dni), already: !r.rows[0] });
}));

app.delete("/api/me", needUser, wrap(async (req, res) => {
  await pool.query("DELETE FROM workers WHERE course=$1 AND dni=$2", [req.course, req.dni]);
  res.json({ ok: true });
}));

// ---------- administración ----------
app.post("/api/admin/login", adminLimiter, (req, res) => {
  const p = String((req.body || {}).password || "");
  if (ADMIN_PASSWORD.length < 4) return res.status(503).json({ error: "Panel no configurado." });
  const a = crypto.createHash("sha256").update(p).digest(), b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: "Contraseña incorrecta." });
  res.json({ token: sign({ t: "a" }, 8) });
});

const LIST_SQL = `SELECT w.course,w.dni,w.name,w.company,w.email,w.created_at,w.last_login,
  coalesce(p.pct,0) pct,p.data,p.exam_ok,p.exam_n,coalesce(p.passed,false) passed,to_char(p.passed_at,'YYYY-MM-DD') passed_at,p.updated_at,coalesce(p.time_sec,0) time_sec,
  w.cert_at,w.cert_origen,w.origen,w.must_change_pin,
  (SELECT count(*)::int FROM sessions s WHERE s.course=w.course AND s.dni=w.dni) connections,
  (SELECT json_build_object('at',f.signed_at,'medical',f.medical) FROM firmas f WHERE f.course=w.course AND f.dni=w.dni) firma
  FROM workers w LEFT JOIN progress p USING(course,dni) WHERE w.course=$1`;
const KIND = { alta: "Alta", login: "Acceso (login)", sesion: "Sesión" };
function rowOut(C, r) {
  const d = sanitize(C, r.data || {}), LESSONS = C.LESSONS;
  return { course: C.id, dni: r.dni, name: r.name, company: r.company, email: r.email, created: r.created_at, lastLogin: r.last_login, updated: r.updated_at,
    timeSec: Math.max(r.time_sec || 0, d.timeSec || 0), pct: r.pct, examOk: r.exam_ok, examN: r.exam_n, passed: r.passed, passedAt: r.passed_at,
    modules: LESSONS.map((n, m) => ({ done: [...Array(n).keys()].filter(i => d.done[`${m}-${i}`]).length + (d.done[`${m}-final`] ? 1 : 0), total: n + 1, final: d.scores[`${m}-final`] ?? null })),
    scores: d.scores, timeByKey: d.timeByKey, attempts: d.attempts, connections: r.connections || 0,
    attemptsTotal: Object.values(d.attempts).reduce((a, b) => a + b, 0), firma: r.firma || null,
    certificado: r.cert_at ? { at: r.cert_at, origen: r.cert_origen || null } : null,
    origen: r.origen || null, primerAccesoPendiente: !!r.must_change_pin };
}
// Cursos disponibles y nº de personas en cada uno (para el selector del panel)
app.get("/api/admin/courses", needAdmin, wrap(async (req, res) => {
  const r = await pool.query("SELECT course, count(*)::int n FROM workers GROUP BY course");
  const n = Object.fromEntries(r.rows.map(x => [x.course, x.n])), act = await estadoCursos();
  res.json({ default: DEFAULT_COURSE, courses: Object.values(COURSES).map(C => ({ id: C.id, name: C.name, panelName: coursePanelName(C), code: C.code, url: C.url, tipo: courseTipo(C), activo: act(C.id), titles: C.meta.titles, lessons: C.LESSONS, totMin: C.meta.tot, examN: C.EXAMN, workers: n[C.id] || 0, needSign: !!C.needSign, puesto: C.puesto || null, certificado: C.certificado, meta: { titles: C.meta.titles, lt: C.meta.lt || null, lessons: C.LESSONS, lessonQ: C.meta.lessonQ, finalN: Array.isArray(C.meta.finalN) ? C.meta.finalN : C.LESSONS.map(() => FINALN), tot: C.meta.tot, examN: C.EXAMN } })) });
}));
// Envío del certificado al cliente: se lee la MISMA configuración que usa la rutina de las 7:00 (certificados_destinatarios.json),
// solo para mostrarla en el panel. No cambia a quién se envía nada.
const CERT_DEST_NOMBRES = { "lorena.segura@housfy.com": "Lorena Segura", "anna.forgas@housfy.com": "Anna Forgàs", "laboral@ferreriabogados.com": "Oriol Masip" };
function envioCertCliente(id) {
  let j = {};
  try { j = JSON.parse(require("fs").readFileSync(path.join(__dirname, "certificados_destinatarios.json"), "utf8")); } catch (e) { j = {}; }
  const v = j && typeof j === "object" ? j[id] : undefined;
  const lista = x => Array.isArray(x) ? x.map(e => String(e).trim()).filter(Boolean) : (typeof x === "string" && x.trim() ? [x.trim()] : []);
  const to = lista(v && typeof v === "object" && !Array.isArray(v) ? (v.to ?? v.emails) : v);
  const enviar = !(v && typeof v === "object" && !Array.isArray(v) && v.enviar === false);
  const cc = v && typeof v === "object" && !Array.isArray(v) ? lista(v.cc ?? v.copia) : [];
  if (!to.length || !enviar) return { envia: false, to: [], cc: [] };
  return { envia: true, to: to.map(e => ({ email: e, nombre: CERT_DEST_NOMBRES[e.toLowerCase()] || null })), cc };
}
// Temario del curso en texto (solo lecciones), para el botón «Temario» del panel
function temarioOf(C) {
  const m = C.meta || {}, t = m.titles || [];
  if (!t.length) return null;
  const out = [C.name, ""];
  t.forEach((tit, i) => {
    out.push(`Lección ${i}. ${tit}`);
  });
  return out.join("\n");
}
// «Mis cursos»: enlaces del alumno, de revisión y del panel de cada curso (solo administración)
app.get("/api/admin/cursos", needAdmin, wrap(async (req, res) => {
  res.set("Cache-Control", "no-store");
  const rev = (id, url) => REVISION_TOKENS[id] ? url.replace(/\/$/, "") + "/?revision=" + encodeURIComponent(REVISION_TOKENS[id]) : null;
  const act = await estadoCursos();
  res.json({ cursos: Object.values(COURSES).map(C => ({ id: C.id, name: C.name, panelName: coursePanelName(C), code: C.code, url: C.url + "/", review: rev(C.id, C.url), admin: C.url + "/admin/", api: true, temario: temarioOf(C), tipo: courseTipo(C), activo: act(C.id), certCliente: envioCertCliente(C.id) }))
    .concat(EXTRA_COURSES.filter(c => c.activo !== false).map(c => ({ id: c.id, name: c.name, code: c.code, url: c.url + "/", review: rev(c.id, c.url), admin: c.admin, api: false, tipo: courseTipo(c), activo: act(c.id), certCliente: envioCertCliente(c.id) }))) });
}));
// Interruptor Activo/Inactivo de un curso (solo visual, en el panel)
app.put("/api/admin/cursos/estado", needAdmin, wrap(async (req, res) => {
  const b = req.body || {}, c = clean(b.course, 16);
  const known = !!COURSES[c] || EXTRA_COURSES.some(x => x.id === c && x.activo !== false);
  if (!known) return res.status(400).json({ error: "Curso no válido." });
  if (typeof b.activo !== "boolean") return res.status(400).json({ error: "Indica activo: true o false." });
  await pool.query("INSERT INTO cursos_estado(course,activo,updated_at) VALUES($1,$2,now()) ON CONFLICT(course) DO UPDATE SET activo=$2, updated_at=now()", [c, b.activo]);
  res.json({ ok: true, course: c, activo: b.activo });
}));
app.get("/api/admin/workers", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)];
  const r = await pool.query(LIST_SQL + " ORDER BY w.company, w.name", [C.id]);
  res.json({ course: C.id, courseName: C.name, workers: r.rows.map(x => rowOut(C, x)), lessons: C.LESSONS, titles: C.meta.titles, finalN: C.id === DEFAULT_COURSE ? FINALN : C.meta.finalN, examN: C.EXAMN });
}));
app.get("/api/admin/workers/:dni", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)];
  const r = await pool.query(LIST_SQL + " AND w.dni=$2", [C.id, normDni(req.params.dni)]);
  if (!r.rows[0]) return res.status(404).json({ error: "No encontrado" });
  const c = await pool.query("SELECT at,kind,ip FROM sessions WHERE course=$1 AND dni=$2 ORDER BY at DESC LIMIT 200", [C.id, r.rows[0].dni]);
  res.json({ worker: { ...rowOut(C, r.rows[0]), connectionLog: c.rows.map(x => ({ at: x.at, ip: x.ip, tool: KIND[x.kind] || x.kind })) } });
}));
// Documentos firmados (entrega de información y revisión médica) de un trabajador
app.get("/api/admin/workers/:dni/firma", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)];
  const r = await pool.query(`SELECT w.name,w.dni,w.company,f.medical,f.centro,f.localidad,f.signature,f.signed_at,f.ip FROM firmas f JOIN workers w USING(course,dni) WHERE f.course=$1 AND f.dni=$2`, [C.id, normDni(req.params.dni)]);
  if (!r.rows[0]) return res.status(404).json({ error: "Este trabajador todavía no ha firmado." });
  const x = r.rows[0];
  res.json({ course: C.id, courseName: C.name, courseCode: C.code, puesto: C.puesto || null, name: x.name, dni: x.dni, company: x.company, medical: x.medical, centro: x.centro, localidad: x.localidad, signature: x.signature, signedAt: x.signed_at, ip: x.ip });
}));
// Trabajadores que han terminado el curso (examen final aprobado)
// ?course=taf (por defecto, igual que antes) · ?course=ofi · ?course=hbd · ?course=bar · ?course=fis · ?course=cat · ?course=lim · ?course=ofg · ?course=mus · ?course=coc · ?course=com · ?course=lmg · ?course=ind · ?course=cam · ?course=nor · ?course=aut · ?course=enf · ?course=tca · ?course=all (todos; id = «curso:DNI» salvo en taf, que mantiene el DNI)
app.get("/api/admin/finalizados", needAdmin, wrap(async (req, res) => {
  const all = req.query.course === "all", C = COURSES[reqCourse(req)];
  const r = await pool.query(`SELECT w.course,w.dni,w.name,w.company,p.exam_ok,p.exam_n,to_char(p.passed_at,'YYYY-MM-DD') passed_at,w.cert_at,w.cert_origen
    FROM workers w JOIN progress p USING(course,dni) WHERE p.passed AND ($1::text IS NULL OR w.course=$1) ORDER BY p.passed_at, w.name`, [all ? null : C.id]);
  res.json({ finalizados: r.rows.map(x => ({ id: x.course === DEFAULT_COURSE ? x.dni : `${x.course}:${x.dni}`, curso: x.course, curso_nombre: COURSES[x.course] ? COURSES[x.course].name : x.course,
    nombre: x.name, empresa: x.company, nota: `${x.exam_ok}/${x.exam_n}`, nota_pct: Math.round(x.exam_ok / x.exam_n * 100), fecha_finalizacion: x.passed_at,
    certificado: x.cert_at ? { at: x.cert_at, origen: x.cert_origen || null } : null })) });
}));
app.post("/api/admin/workers/:dni/restaurar-apto", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)], dni = normDni(req.params.dni);
  const w = await pool.query("SELECT dni FROM workers WHERE course=$1 AND dni=$2", [C.id, dni]);
  if (!w.rows[0]) return res.status(404).json({ error: "No encontrado" });
  const examN = Math.min(Math.max(parseInt(req.body && req.body.examN, 10) || C.EXAMN, 1), C.EXAMN);
  const minPass = Math.ceil(examN * 0.7);
  const examOk = Math.min(Math.max(parseInt(req.body && req.body.examOk, 10) || examN, minPass), examN);
  const passedAt = isDate(req.body && req.body.passedAt) ? req.body.passedAt : new Date().toISOString().slice(0, 10);
  const prev = await loadProgress(C, dni);
  const done = {};
  const scores = { ...(prev.scores || {}) };
  for (const k of C.KEYS) {
    done[k] = 1;
    if (k !== "exam" && scores[k] == null) scores[k] = C.maxScore(k);
  }
  const data = {
    done, scores,
    exam: { ok: examOk, n: examN, pass: true, date: passedAt },
    last: "exam",
    timeSec: prev.timeSec || 0,
    timeByKey: prev.timeByKey || {},
    attempts: prev.attempts || {}
  };
  await pool.query(PROG_UPSERT, progArgs(C, dni, data));
  const jg = await pool.query("SELECT key FROM juegos WHERE course=$1", [C.id]);
  for (const row of jg.rows) await pool.query("INSERT INTO juegos_ok(course,dni,key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [C.id, dni, row.key]);
  res.json({ ok: true, pct: pctOf(C, data), passed: true, examOk, examN, passedAt });
}));
app.post("/api/admin/workers/:dni/certificado", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)], dni = normDni(req.params.dni);
  const r = await pool.query("SELECT w.dni, coalesce(p.passed,false) passed, w.cert_at, w.cert_origen FROM workers w LEFT JOIN progress p USING(course,dni) WHERE w.course=$1 AND w.dni=$2", [C.id, dni]);
  if (!r.rows[0]) return res.status(404).json({ error: "No encontrado" });
  if (!r.rows[0].passed) return res.status(400).json({ error: "Solo se puede certificar a un alumno APTO." });
  const origen = req.body && req.body.origen === "automatico" ? "automatico" : "manual";
  let at = new Date();
  if (req.body && req.body.at) { const d = new Date(req.body.at); if (!isNaN(d.getTime())) at = d; }
  if (r.rows[0].cert_at && !(req.body && req.body.forzar)) {
    return res.json({ ok: true, ya_estaba: true, certificado: { at: r.rows[0].cert_at, origen: r.rows[0].cert_origen || null } });
  }
  await pool.query("UPDATE workers SET cert_at=$3, cert_origen=$4 WHERE course=$1 AND dni=$2", [C.id, dni, at, origen]);
  res.json({ ok: true, ya_estaba: false, certificado: { at, origen } });
}));
app.delete("/api/admin/workers/:dni/certificado", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)], dni = normDni(req.params.dni);
  const r = await pool.query("UPDATE workers SET cert_at=NULL, cert_origen=NULL WHERE course=$1 AND dni=$2 RETURNING dni", [C.id, dni]);
  if (!r.rowCount) return res.status(404).json({ error: "No encontrado" });
  res.json({ ok: true, certificado: null });
}));
// Restablecer el PIN de un trabajador (lo ha olvidado). Solo cambia pin_hash: no toca progreso, firmas, juegos ni conexiones.
app.put("/api/admin/workers/:dni/pin", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)], dni = normDni(req.params.dni), pin = (req.body || {}).pin;
  if (!validPin(pin)) return res.status(400).json({ error: "El PIN nuevo debe tener entre 4 y 40 caracteres." });
  const hash = await bcrypt.hash(pin, 10);
  const r = await pool.query("UPDATE workers SET pin_hash=$3 WHERE course=$1 AND dni=$2 RETURNING name, dni", [C.id, dni, hash]);
  if (!r.rows[0]) return res.status(404).json({ error: "No encontrado" });
  res.json({ ok: true, course: C.id, dni: r.rows[0].dni, name: r.rows[0].name });
}));
app.delete("/api/admin/workers/:dni", needAdmin, wrap(async (req, res) => {
  const r = await pool.query("DELETE FROM workers WHERE course=$1 AND dni=$2", [reqCourse(req), normDni(req.params.dni)]);
  res.json({ deleted: r.rowCount });
}));
// Copia de seguridad completa (solo administración): todas las filas de workers, progress y sessions
app.get("/api/admin/backup", needAdmin, wrap(async (req, res) => {
  const out = { at: new Date().toISOString() };
  for (const t of ["workers", "progress", "sessions", "firmas"]) out[t] = (await pool.query(`SELECT * FROM ${t}`)).rows;
  res.json(out);
}));
const fmtT = t => { const m = Math.floor((t || 0) / 60); return `${Math.floor(m / 60)} h ${m % 60} min`; };
const csvCell = v => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
app.get("/api/admin/export.csv", needAdmin, wrap(async (req, res) => {
  const q = String(req.query.q || "").toLowerCase().slice(0, 80), emp = String(req.query.empresa || "").slice(0, 80);
  const C = COURSES[reqCourse(req)], LESSONS = C.LESSONS;
  const r = await pool.query(LIST_SQL + " ORDER BY w.company, w.name", [C.id]);
  const rows = r.rows.map(x => rowOut(C, x)).filter(w => (!emp || w.company === emp) && (!q || (w.name + " " + w.dni + " " + w.email + " " + w.company).toLowerCase().includes(q)));
  const f = d => d ? new Date(d).toLocaleString("es-ES", { timeZone: "Europe/Madrid" }) : "";
  const head = ["Nombre", "DNI/NIE", "Empresa", "Correo", "Alta", "Último acceso", "Progreso %", "Tiempo conexión", "Nº conexiones", "Intentos test", ...LESSONS.map((_, m) => C.id === DEFAULT_COURSE ? `Test M${m + 1} (/${FINALN})` : `Test L${m} (/${C.meta.finalN[m]})`), "Examen final", "Resultado", "Fecha aprobado"];
  const lines = [head, ...rows.map(w => [w.name, w.dni, w.company, w.email, f(w.created), f(w.lastLogin), w.pct, fmtT(w.timeSec), w.connections, w.attemptsTotal, ...w.modules.map(m => m.final ?? ""), w.examOk != null ? `${w.examOk}/${w.examN}` : "", w.passed ? "APTO" : "NO APTO", w.passedAt ? w.passedAt.split("-").reverse().join("/") : ""])];
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="trabajadores-prl-${C.id}-${new Date().toISOString().slice(0, 10)}.csv"` });
  res.send("\ufeff" + lines.map(l => l.map(csvCell).join(";")).join("\r\n"));
}));

// ---------- Vista de progreso para el cliente (solo lectura) ----------
// Enlaces por cliente con la variable de entorno CLIENT_VIEW_TOKENS = {"<token>":{"courses":["ofi"],"nombre":"Grupo Housfy"}}.
// Solo devuelve los trabajadores de los cursos del token: sin PIN, sin correos, sin firmas, sin datos de administración.
let CLIENT_VIEW_TOKENS = {};
try { CLIENT_VIEW_TOKENS = JSON.parse(process.env.CLIENT_VIEW_TOKENS || "{}"); if (!CLIENT_VIEW_TOKENS || typeof CLIENT_VIEW_TOKENS !== "object" || Array.isArray(CLIENT_VIEW_TOKENS)) CLIENT_VIEW_TOKENS = {}; } catch (e) { console.warn("CLIENT_VIEW_TOKENS no es un JSON válido"); CLIENT_VIEW_TOKENS = {}; }
const sha = s => crypto.createHash("sha256").update(String(s)).digest();
function clientViewOf(tok) {
  if (typeof tok !== "string" || tok.length < 24 || tok.length > 200) return null;
  const h = sha(tok);
  let found = null;
  for (const [k, v] of Object.entries(CLIENT_VIEW_TOKENS)) if (k.length >= 24 && crypto.timingSafeEqual(sha(k), h) && v && typeof v === "object") found = v;
  if (!found) return null;
  const courses = (Array.isArray(found.courses) ? found.courses : []).filter(c => COURSES[c]);
  return courses.length ? { courses, nombre: clean(found.nombre, 80) || "Cliente", puedeCargar: found.puedeCargar === true } : null;
}
const clienteLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 120, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiadas peticiones. Espera unos minutos." } });
const madDate = d => { if (!d) return null; const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(d)).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
// Apartado/lección en la que está el alumno: primer hito de la secuencia que aún no ha superado (avance secuencial)
function posicionActual(C, d, passed) {
  if (passed) return "Curso finalizado";
  const off = C.id === DEFAULT_COURSE ? 1 : 0, lt = C.meta.lt || [];
  const k = C.KEYS.find(k => !d.done[k]) || "exam";
  if (k === "exam") return "Examen final";
  const [m, p] = k.split("-"), ln = +m + off;
  if (p === "final") return `Lección ${ln} · Test de la lección`;
  const t = (lt[m] || [])[+p];
  return `Lección ${ln} · Apartado ${ln}.${+p + 1}${t ? " " + t : ""}`;
}
function clienteRow(C, r) {
  const d = sanitize(C, r.data || {}), pct = r.pct || 0, passed = !!r.passed;
  const started = pct > 0 || (r.time_sec || 0) > 0 || Object.keys(d.scores).length > 0 || Object.keys(d.attempts).length > 0 || (!!d.last && d.last !== "home") || !!d.exam;
  const estado = passed ? "apto" : started ? "en_curso" : "sin_empezar";
  const examen = passed ? "apto" : (r.exam_ok != null || d.exam) ? "no_apto" : "pendiente";
  return {
    curso: C.id, nombre: r.name, dni: r.dni, sociedad: r.company || "", pct,
    actual: r.must_change_pin ? "Pendiente de primer acceso" : started || passed ? posicionActual(C, d, passed) : "Sin empezar",
    estado, examen,
    examenNota: r.exam_ok != null && r.exam_n ? `${r.exam_ok}/${r.exam_n}` : null,
    fechaFinalizacion: passed ? r.passed_at : null,
    fechaAlta: madDate(r.created_at)
  };
}
app.get("/api/cliente/progreso", clienteLimiter, wrap(async (req, res) => {
  const tok = req.get("x-client-token") || (typeof req.query.k === "string" ? req.query.k : "");
  const cv = clientViewOf(tok);
  if (!cv) return res.status(401).json({ error: "Enlace no válido. Pide a Previjob el enlace de acceso." });
  const trabajadores = [];
  for (const c of cv.courses) {
    const C = COURSES[c];
    const r = await pool.query(LIST_SQL + " ORDER BY w.company, w.name", [C.id]);
    for (const x of r.rows) trabajadores.push(clienteRow(C, x));
  }
  const CC = cv.puedeCargar ? cargaCurso(cv) : null;
  res.json({ cliente: cv.nombre, cursos: cv.courses.map(c => ({ id: c, nombre: COURSES[c].name })), generado: new Date().toISOString(), trabajadores,
    carga: CC ? { permitido: true, curso: CC.id, empresas: CC.empresasLista, url: CC.url, max: CARGA_MAX } : { permitido: false } });
}));

// ---------- Carga de trabajadores por el cliente (solo altas nuevas; nunca modifica ni borra) ----------
const CARGA_MAX = 500;
const cargaCurso = cv => { const c = cv.courses.find(id => COURSES[id] && COURSES[id].empresasLista); return c ? COURSES[c] : null; };
const normEmp = s => String(s || "").normalize("NFC").replace(/\s+/g, " ").trim().toLocaleUpperCase("es");
async function validarFilas(C, filas) {
  const emp = new Map(C.empresasLista.map(e => [normEmp(e), e]));
  const out = [], vistos = new Map();
  filas.forEach((f, i) => {
    const o = f && typeof f === "object" ? f : {};
    const nombre = clean(o.nombre, 80), dni = normDni(clean(o.dni, 20)), correo = clean(o.correo, 100).toLowerCase(), sociedadIn = clean(o.sociedad, 120);
    const fila = Number.isInteger(o.fila) && o.fila > 0 && o.fila < 100000 ? o.fila : i + 2;
    const errores = [], sociedad = emp.get(normEmp(sociedadIn)) || null;
    if (nombre.length < 5 || !nombre.includes(" ")) errores.push("nombre y apellidos");
    if (!validDni(dni)) errores.push("DNI/NIE no válido (revisa la letra)");
    if (!sociedad) errores.push("sociedad no reconocida (debe ser una de la lista)");
    if (!validMail(correo)) errores.push("correo no válido");
    if (validDni(dni)) { if (vistos.has(dni)) errores.push(`DNI/NIE repetido en el archivo (también en la fila ${vistos.get(dni)})`); else vistos.set(dni, fila); }
    out.push({ fila, nombre, dni, sociedad: sociedad || sociedadIn, correo, estado: errores.length ? "error" : "ok", errores });
  });
  const dnis = [...new Set(out.filter(x => validDni(x.dni)).map(x => x.dni))];
  const ex = dnis.length ? new Set((await pool.query("SELECT dni FROM workers WHERE course=$1 AND dni = ANY($2::text[])", [C.id, dnis])).rows.map(x => x.dni)) : new Set();
  for (const x of out) if (ex.has(x.dni) && !x.errores.some(e => e.startsWith("DNI/NIE repetido"))) { x.estado = "omitir"; x.errores = ["ya dado de alta, se omite"]; }
  return out;
}
function cargaCtx(req, res) {
  const cv = clientViewOf(req.get("x-client-token") || "");
  if (!cv) { res.status(401).json({ error: "Enlace no válido. Pide a Previjob el enlace de acceso." }); return null; }
  const C = cv.puedeCargar ? cargaCurso(cv) : null;
  if (!C) { res.status(403).json({ error: "Este enlace no tiene permiso para cargar trabajadores." }); return null; }
  const filas = req.body && req.body.filas;
  if (!Array.isArray(filas) || !filas.length) { res.status(400).json({ error: "No hay filas que cargar." }); return null; }
  if (filas.length > CARGA_MAX) { res.status(400).json({ error: `Máximo ${CARGA_MAX} trabajadores por carga. Divide el archivo.` }); return null; }
  return { C, filas };
}
const cuenta = v => ({ nuevos: v.filter(x => x.estado === "ok").length, omitidos: v.filter(x => x.estado === "omitir").length, errores: v.filter(x => x.estado === "error").length });
const cargaValLimiter = rateLimit({ windowMs: 60 * 60e3, limit: 60, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiadas comprobaciones. Inténtalo más tarde." } });
const cargaLimiter = rateLimit({ windowMs: 60 * 60e3, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiadas cargas seguidas. Inténtalo más tarde." } });
app.post("/api/cliente/trabajadores/validar", cargaValLimiter, wrap(async (req, res) => {
  const x = cargaCtx(req, res); if (!x) return;
  const filas = await validarFilas(x.C, x.filas);
  res.json({ filas, resumen: cuenta(filas) });
}));
app.post("/api/cliente/trabajadores/carga", cargaLimiter, wrap(async (req, res) => {
  const x = cargaCtx(req, res); if (!x) return;
  const { C } = x, filas = await validarFilas(C, x.filas), creados = [];
  for (const f of filas) {
    if (f.estado !== "ok") continue;
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const hash = await bcrypt.hash(pin, 10);
    const r = await pool.query(`INSERT INTO workers(course,dni,name,company,email,pin_hash,consent_at,last_login,must_change_pin,origen) VALUES($1,$2,$3,$4,$5,$6,NULL,NULL,true,'carga_cliente') ON CONFLICT(course,dni) DO NOTHING RETURNING dni`, [C.id, f.dni, f.nombre, f.sociedad, f.correo, hash]);
    if (!r.rows[0]) { f.estado = "omitir"; f.errores = ["ya dado de alta, se omite"]; continue; }
    await storeProgress(C, f.dni, enforce(C, sanitize(C, {})).data);
    f.estado = "creado"; creados.push({ nombre: f.nombre, dni: f.dni, sociedad: f.sociedad, correo: f.correo, pin });
  }
  res.set("Cache-Control", "no-store");
  res.json({ creados, filas: filas.map(f => ({ fila: f.fila, dni: f.dni, estado: f.estado, errores: f.errores })), resumen: { creados: creados.length, omitidos: filas.filter(f => f.estado === "omitir").length, errores: filas.filter(f => f.estado === "error").length }, url: C.url });
}));

// ---------- Resumen mensual de finalizados (facturación) ----------
// Cuenta a los alumnos APTO del curso seleccionado (misma definición que el panel: p.passed) agrupados por mes de la fecha de finalización
// (passed_at, la misma «Fecha» que muestra el panel). Solo lectura, solo administración.
const MESES_ES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const etiquetaMes = ym => { const [y, m] = ym.split("-"); return `${MESES_ES[+m - 1]} ${y}`; };
const mesAnterior = ym => { let [y, m] = ym.split("-").map(Number); m--; if (m === 0) { m = 12; y--; } return `${y}-${String(m).padStart(2, "0")}`; };
app.get("/api/admin/resumen-mensual", needAdmin, wrap(async (req, res) => {
  const C = COURSES[reqCourse(req)];
  const r = await pool.query(`SELECT w.dni,w.name,w.company,to_char(p.passed_at,'YYYY-MM-DD') fecha,to_char(p.passed_at,'YYYY-MM') mes,p.exam_ok,p.exam_n,w.cert_at
    FROM workers w JOIN progress p USING(course,dni) WHERE w.course=$1 AND p.passed ORDER BY p.passed_at NULLS LAST, w.company, w.name`, [C.id]);
  const meses = new Map(), sinFecha = [];
  for (const x of r.rows) {
    const t = { nombre: x.name, dni: x.dni, empresa: x.company || "", fecha: x.fecha, nota: x.exam_ok != null && x.exam_n ? `${x.exam_ok}/${x.exam_n}` : null, certificado: x.cert_at ? madDate(x.cert_at) : null };
    if (!x.mes) { sinFecha.push(t); continue; }
    if (!meses.has(x.mes)) meses.set(x.mes, { mes: x.mes, etiqueta: etiquetaMes(x.mes), total: 0, empresas: {}, trabajadores: [] });
    const m = meses.get(x.mes); m.total++; m.trabajadores.push(t); const e = t.empresa || "(sin empresa)"; m.empresas[e] = (m.empresas[e] || 0) + 1;
  }
  const mesActual = madDate(new Date()).slice(0, 7), mesPrevio = mesAnterior(mesActual);
  for (const ym of [mesActual, mesPrevio]) if (!meses.has(ym)) meses.set(ym, { mes: ym, etiqueta: etiquetaMes(ym), total: 0, empresas: {}, trabajadores: [] });
  const lista = [...meses.values()].sort((a, b) => b.mes.localeCompare(a.mes)).map(m => ({ ...m, actual: m.mes === mesActual, anterior: m.mes === mesPrevio,
    empresas: Object.entries(m.empresas).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "es")).map(([empresa, n]) => ({ empresa, n })) }));
  res.set("Cache-Control", "no-store");
  res.json({ course: C.id, courseName: C.name, panelName: coursePanelName(C), mesActual, mesPrevio, total: r.rows.length, sinFecha, meses: lista, generado: new Date().toISOString() });
}));

// ---------- estáticos: solo el curso y el panel ----------
app.get(["/", "/index.html"], (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/admin", (req, res, next) => req.path.endsWith("/") ? next() : res.redirect(301, "/admin/" + (req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "")));
// Panel de administración ÚNICO para todos los cursos (las páginas /admin/ de cada curso redirigen aquí)
app.get(["/admin/", "/admin/index.html"], (req, res) => { res.set("Cache-Control", "no-cache"); res.sendFile(path.join(__dirname, "panel", "index.html")); });
app.get("/admin/certificado-plantilla.html", (req, res) => { res.set("Cache-Control", "no-cache"); res.sendFile(path.join(__dirname, "panel", "certificado-plantilla.html")); });
app.get("/admin/firma-sello.png", (req, res) => { res.set("Cache-Control", "public, max-age=86400"); res.sendFile(path.join(__dirname, "panel", "firma-sello.png")); });
app.get("/admin/logo-certificado.png", (req, res) => { res.set("Cache-Control", "public, max-age=86400"); res.sendFile(path.join(__dirname, "panel", "logo-certificado.png")); });
// Redirección desde /admin-v2 a /admin/ (la nueva interfaz v2 es ya el panel principal)
app.get(["/admin-v2", "/admin-v2/", "/admin-v2/index.html"], (req, res) => res.redirect(301, "/admin/" + (req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "")));
app.get("/cliente", (req, res, next) => req.path.endsWith("/") ? next() : res.redirect(301, "/cliente/" + (req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "")));
app.get("/cliente/xlsx.full.min.js", (req, res) => { res.set({ "Cache-Control": "public, max-age=86400", "Content-Type": "application/javascript; charset=utf-8" }); res.sendFile(path.join(__dirname, "cliente", "xlsx.full.min.js")); });
app.get("/cliente/plantilla-alta-trabajadores.xlsx", (req, res) => { res.set({ "Cache-Control": "no-cache" }); res.sendFile(path.join(__dirname, "cliente", "plantilla-alta-trabajadores.xlsx")); });
app.get(["/cliente/", "/cliente/index.html"], (req, res) => { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" }); res.sendFile(path.join(__dirname, "cliente", "index.html")); });
app.use((req, res) => res.status(404).json({ error: "No encontrado" }));

init().then(() => app.listen(PORT, () => console.log("Escuchando en " + PORT))).catch(e => { console.error("Error iniciando BD", e); process.exit(1); });
