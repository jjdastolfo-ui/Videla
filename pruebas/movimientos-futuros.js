// Se corre con: node pruebas/todo.js  (o node pruebas/<archivo>.js)
const RAIZ = require("path").join(__dirname, "..");
// Corre las consultas REALES del server parcheado contra una base de prueba.
// Caso: una venta a 60 días cargada con fecha futura no puede mover la caja de hoy.
const fs = require("fs");
const Database = require("better-sqlite3");

const HOY = new Date().toISOString().slice(0, 10);
const mas = d => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

function baseCon(kg) {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE transacciones (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT,
    concepto TEXT, ingreso REAL DEFAULT 0, egreso REAL DEFAULT 0
    ${kg ? ", ingreso_kg REAL DEFAULT 0, egreso_kg REAL DEFAULT 0, precio_mag REAL" : ""});`);
  const ins = kg
    ? db.prepare("INSERT INTO transacciones (fecha,concepto,ingreso,egreso,ingreso_kg,egreso_kg,precio_mag) VALUES (?,?,?,?,?,?,?)")
    : db.prepare("INSERT INTO transacciones (fecha,concepto,ingreso,egreso) VALUES (?,?,?,?)");
  const add = (f, c, i, e) => kg ? ins.run(f, c, i, e, i / 1000, e / 1000, 1000) : ins.run(f, c, i, e);
  add("2026-06-10", "VENTA HACIENDA", 50000, 0);   // cobrado
  add("2026-11-20", "ALQUILER", 0, 4000);          // pagado
  add(HOY,          "COMBUSTIBLE", 0, 100);        // hoy cuenta
  add(mas(60),      "VENTA HACIENDA", 28000, 0);   // la venta a 60 días
  add(mas(90),      "ARRENDAMIENTO", 0, 5000);     // un pago futuro
  return db;
}

// Las consultas tal como quedaron en el server. Se verifica que estén
// textualmente en el archivo antes de correrlas: si alguien las cambia, la
// prueba avisa en vez de pasar probando otra cosa.
const Q_USD_CAJA = "SELECT COALESCE(SUM(ingreso),0) ing, COALESCE(SUM(egreso),0) egr FROM transacciones WHERE fecha >= ? AND fecha <= ?";
const Q_USD_FUT  = "SELECT COALESCE(SUM(ingreso),0) ing, COALESCE(SUM(egreso),0) egr FROM transacciones WHERE fecha > ?";
const kgSuma = cond => `
      SELECT
        COALESCE(SUM(CASE WHEN ingreso_kg > 0 THEN ingreso_kg
                          WHEN ingreso > 0 AND precio_mag > 0 THEN ingreso / precio_mag
                          ELSE 0 END), 0) ing,
        COALESCE(SUM(CASE WHEN egreso_kg > 0 THEN egreso_kg
                          WHEN egreso > 0 AND precio_mag > 0 THEN egreso / precio_mag
                          ELSE 0 END), 0) egr
      FROM transacciones WHERE ${cond}`;
const Q_KG_CAJA = `
    SELECT
      COALESCE(SUM(CASE WHEN ingreso_kg > 0 THEN ingreso_kg
                        WHEN ingreso > 0 AND precio_mag > 0 THEN ingreso / precio_mag
                        ELSE 0 END), 0) ing,
      COALESCE(SUM(CASE WHEN egreso_kg > 0 THEN egreso_kg
                        WHEN egreso > 0 AND precio_mag > 0 THEN egreso / precio_mag
                        ELSE 0 END), 0) egr,
      COALESCE(SUM(CASE WHEN ingreso > 0 AND ingreso_kg = 0 AND COALESCE(precio_mag,0) = 0 THEN 1
                        WHEN egreso  > 0 AND egreso_kg  = 0 AND COALESCE(precio_mag,0) = 0 THEN 1
                        ELSE 0 END), 0) sin_kg
    FROM transacciones WHERE fecha >= ? AND fecha <= ?`;
const Q_KG_FUT = kgSuma("fecha > ?");

const ok = [], mal = [];
const chequear = (t, cond, det) => (cond ? ok : mal).push(t + (cond ? "" : "  ← " + det));

// Prueba el servidor de ESTE repo. Detecta solo si lleva kg de carne.
const SRC = require("fs").readFileSync(RAIZ + "/server.js", "utf8");
const ESTE = require("path").basename(RAIZ);
for (const [nombre, archivo, kg] of [
  [ESTE, RAIZ + "/server.js", SRC.includes("ingreso_kg REAL DEFAULT 0")]
]) {
  const src = fs.readFileSync(archivo, "utf8");
  const db = baseCon(kg);
  const desde = "2025-03-01";

  const qCaja = kg ? Q_KG_CAJA : Q_USD_CAJA;
  const qFut = kg ? Q_KG_FUT : Q_USD_FUT;
  chequear(`${nombre}: la consulta de caja del archivo es la que se prueba`, src.includes(qCaja.trim()), "no está textual en server.js");
  chequear(`${nombre}: la consulta de lo futuro del archivo es la que se prueba`, src.includes(qFut.trim()), "no está textual en server.js");

  const c = db.prepare(qCaja).get(desde, HOY);
  const f = db.prepare(qFut).get(HOY);
  const caja = Math.round((c.ing - c.egr) * 100) / 100;
  const porCobrar = Math.round((f.ing || 0) * 100) / 100;
  const porPagar = Math.round((f.egr || 0) * 100) / 100;

  const esperaCaja = kg ? (50000 - 4000 - 100) / 1000 : 50000 - 4000 - 100;
  const esperaCobrar = kg ? 28 : 28000;
  const esperaPagar = kg ? 5 : 5000;

  chequear(`${nombre}: la caja NO incluye la venta a 60 días`, Math.abs(caja - esperaCaja) < 0.01, `caja=${caja} esperado=${esperaCaja}`);
  chequear(`${nombre}: la caja sí incluye lo de hoy`, caja !== 0, caja);
  chequear(`${nombre}: la venta futura aparece como por cobrar`, Math.abs(porCobrar - esperaCobrar) < 0.01, porCobrar);
  chequear(`${nombre}: el pago futuro aparece como por pagar`, Math.abs(porPagar - esperaPagar) < 0.01, porPagar);

  // La marca que usa el tablero para pintarlo distinto
  const filas = db.prepare("SELECT * FROM transacciones ORDER BY fecha DESC").all()
    .map(r => ({ ...r, futuro: String(r.fecha || "") > HOY }));
  chequear(`${nombre}: marca 2 movimientos como futuros`, filas.filter(r => r.futuro).length === 2, filas.filter(r => r.futuro).length);
  chequear(`${nombre}: el de hoy NO queda marcado futuro`, !filas.find(r => r.fecha === HOY).futuro, "el de hoy quedó en rojo");
}

console.log(ok.map(x => "  ✓ " + x).join("\n"));
if (mal.length) { console.log("\n" + mal.map(x => "  ✗ " + x).join("\n")); process.exit(1); }
console.log(`\n  ${ok.length}/${ok.length} pasaron.`);
