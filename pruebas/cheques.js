// Se corre con: node pruebas/todo.js  (o node pruebas/<archivo>.js)
const RAIZ = require("path").join(__dirname, "..");
// Comprueba que cargar un cheque en cartera nunca pida el precio MAG, y que
// Videla lo siga exigiendo donde sí se escribe en el flujo de caja.
// El caso feo: una base de Improlux que arrastra columnas kg de un build viejo.
const Database = require("better-sqlite3");
const cheques = require(RAIZ + "/cheques.js");

function base({ conColumnasKg }) {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE transacciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, concepto TEXT, detalle TEXT,
    ingreso REAL DEFAULT 0, egreso REAL DEFAULT 0,
    ${conColumnasKg ? "ingreso_kg REAL DEFAULT 0, egreso_kg REAL DEFAULT 0, precio_mag REAL, semana_mag TEXT," : ""}
    proveedor TEXT, es_cc INTEGER DEFAULT 0, tc REAL, fuente TEXT);
   CREATE TABLE cc_movimientos (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, proveedor TEXT, monto REAL, medio TEXT, notas TEXT);
   CREATE TABLE cheques (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha_emision TEXT NOT NULL,
     fecha_cobro TEXT, tipo TEXT NOT NULL, proveedor TEXT, monto REAL NOT NULL,
     estado TEXT DEFAULT 'PENDIENTE', banco TEXT, concepto TEXT,
     created_at TEXT DEFAULT (datetime('now')));`);
  cheques.init(db);
  return db;
}

const ok = [], mal = [];
const chequear = (t, cond, det) => (cond ? ok : mal).push(t + (cond ? "" : "  ← " + det));
const corrr = (db, accion, ctx) => cheques.ejecutarAccion(db, accion, ctx);

// ── IMPROLUX / AMAKAIK: nunca kg, aunque la base tenga las columnas sueltas ──
for (const sucia of [false, true]) {
  const db = base({ conColumnasKg: sucia });
  const ctx = { moneda: "USD", lleva_kg: false };
  const etiqueta = sucia ? "Improlux con columnas kg sueltas" : "Improlux limpio";

  const r1 = corrr(db, { accion: "recibir_cheque", monto: 5000, recibido_de: "FRIGORIFICO", numero: "A1", fecha_cobro: "2026-12-20", es_electronico: true }, ctx);
  chequear(`${etiqueta}: carga el cobro futuro en cartera`, !/MAG/i.test(String(r1)), String(r1).slice(0, 90));

  const r2 = corrr(db, { accion: "cobrar_cheque", cheque: "A1", fecha: "2026-12-20" }, ctx);
  chequear(`${etiqueta}: lo cobra sin pedir MAG`, !/MAG/i.test(String(r2)), String(r2).slice(0, 90));
  const t = db.prepare("SELECT * FROM transacciones").all();
  chequear(`${etiqueta}: el cobro entró al flujo`, t.length === 1 && t[0].ingreso === 5000, JSON.stringify(t));

  const r3 = corrr(db, { accion: "recibir_cheque", monto: 900, recibido_de: "X", numero: "A2" }, ctx);
  const r4 = corrr(db, { accion: "endosar_cheque", cheque: "A2", a: "PROVEEDOR Z", fecha: "2026-12-21" }, ctx);
  chequear(`${etiqueta}: endosa sin pedir MAG`, !/MAG/i.test(String(r4)), String(r4).slice(0, 90));
}

// ── VIDELA: sigue exigiendo el precio donde escribe en el flujo ─────────────
{
  const db = base({ conColumnasKg: true });
  const sinPrecio = { moneda: "ARS", lleva_kg: true };
  const conPrecio = { moneda: "ARS", lleva_kg: true, precio_mag: 2500, semana_mag: "2026-W47" };

  const r1 = corrr(db, { accion: "recibir_cheque", monto: 1000000, recibido_de: "CONSIGNATARIO", numero: "V1", fecha_cobro: "2026-12-20" }, sinPrecio);
  chequear("Videla: cargar en cartera ya NO pide MAG", !/MAG/i.test(String(r1)), String(r1).slice(0, 90));

  const r2 = corrr(db, { accion: "cobrar_cheque", cheque: "V1", fecha: "2026-12-20" }, sinPrecio);
  chequear("Videla: cobrar SIN precio sigue frenando", /MAG/i.test(String(r2)), String(r2).slice(0, 90));

  const r3 = corrr(db, { accion: "cobrar_cheque", cheque: "V1", fecha: "2026-12-20" }, conPrecio);
  chequear("Videla: cobrar CON precio escribe", !/MAG/i.test(String(r3)), String(r3).slice(0, 90));
  const t = db.prepare("SELECT * FROM transacciones").get();
  chequear("Videla: guardó el gemelo en kg", t && Math.abs(t.ingreso_kg - 400) < 0.01, t && t.ingreso_kg);
}

console.log(ok.map(x => "  ✓ " + x).join("\n"));
if (mal.length) { console.log("\n" + mal.map(x => "  ✗ " + x).join("\n")); process.exit(1); }
console.log(`\n  ${ok.length}/${ok.length} pasaron.`);
