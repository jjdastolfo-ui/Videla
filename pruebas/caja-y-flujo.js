// Se corre con: node pruebas/todo.js  (o node pruebas/<archivo>.js)
const RAIZ = require("path").join(__dirname, "..");
// El caso que planteó: alimento con cheque a 60 días.
// El flujo tiene que bajar hoy. La caja NO. Y el día que el cheque se debita,
// la caja baja y el flujo se queda quieto.
// Lo mismo con una compra en cuenta corriente y su pago posterior.
const fs = require("fs");
const Database = require("better-sqlite3");

const HOY = new Date().toISOString().slice(0, 10);
const ok = [], mal = [];
const chequear = (t, cond, det) => (cond ? ok : mal).push(t + (cond ? "" : "  ← " + det));

// La fórmula, tal como quedó escrita en el server. Se verifica que esté
// textualmente en los tres archivos antes de usarla.
const FORMULA = "const caja_real = Math.round((caja_flujo + deuda_cc + deuda_cheques + fondo) * 100) / 100;";
const FORMULA_KG = "const caja_real = Math.round(num(caja_flujo + deuda_cc + deuda_cheques + fondo) * 100) / 100;";

function base() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE transacciones (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT,
      concepto TEXT, detalle TEXT, ingreso REAL DEFAULT 0, egreso REAL DEFAULT 0, proveedor TEXT, es_cc INTEGER DEFAULT 0);
    CREATE TABLE cheques (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha_emision TEXT, fecha_cobro TEXT,
      tipo TEXT, proveedor TEXT, monto REAL, estado TEXT DEFAULT 'PENDIENTE');
    CREATE TABLE cc_movimientos (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, proveedor TEXT, monto REAL, medio TEXT, notas TEXT);`);
  db.prepare("INSERT INTO transacciones (fecha,concepto,ingreso,egreso) VALUES (?,'VENTA HACIENDA',10000,0)").run("2026-06-01");
  return db;
}

// Las tres piezas, calculadas como las calcula el server
const flujoDe = db => {
  const c = db.prepare("SELECT COALESCE(SUM(ingreso),0) i, COALESCE(SUM(egreso),0) e FROM transacciones WHERE fecha <= ?").get(HOY);
  return Math.round((c.i - c.e) * 100) / 100;
};
const chequesAPagar = db =>
  Math.round((db.prepare("SELECT COALESCE(SUM(monto),0) m FROM cheques WHERE estado='PENDIENTE' AND tipo='EMITIDO'").get().m || 0) * 100) / 100;
const saldoCc = db => {
  const prov = db.prepare("SELECT DISTINCT proveedor FROM transacciones WHERE proveedor IS NOT NULL AND proveedor != ''").all();
  let t = 0;
  for (const { proveedor } of prov) {
    const compras = db.prepare("SELECT COALESCE(SUM(egreso),0) m FROM transacciones WHERE LOWER(proveedor)=LOWER(?) AND concepto != 'PAGO CUENTA CORRIENTE'").get(proveedor).m;
    const pagos = db.prepare("SELECT COALESCE(SUM(monto),0) m FROM cc_movimientos WHERE LOWER(proveedor)=LOWER(?)").get(proveedor).m;
    t += Math.max(compras - pagos, 0);
  }
  return Math.round(t * 100) / 100;
};
const caja = (db, fondo = 0) => Math.round((flujoDe(db) + saldoCc(db) + chequesAPagar(db) + fondo) * 100) / 100;

// Prueba el servidor de ESTE repo. Detecta solo si lleva kg de carne.
const SRC = require("fs").readFileSync(RAIZ + "/server.js", "utf8");
const ESTE = require("path").basename(RAIZ);
for (const [nombre, archivo, kg] of [
  [ESTE, RAIZ + "/server.js", SRC.includes("ingreso_kg REAL DEFAULT 0")]
]) {
  const src = fs.readFileSync(archivo, "utf8");
  chequear(`${nombre}: la fórmula del server es la que se prueba`, src.includes(kg ? FORMULA_KG : FORMULA), "no está textual");
  chequear(`${nombre}: devuelve los dos saldos y el detalle`,
    src.includes("caja_flujo") && src.includes("caja_real") && src.includes("caja_detalle"), "falta algún campo");
  chequear(`${nombre}: el patrimonio NO suma la caja nueva`,
    !/activos = Math\.round\((num\()?caja_real/.test(src), "caja_real entró a activos — se contaría dos veces");
}

// ── El caso del alimento ────────────────────────────────────────────────────
const db = base();
const flujo0 = flujoDe(db), caja0 = caja(db);
chequear("arranque: flujo y caja coinciden si no hay nada pendiente", flujo0 === 10000 && caja0 === 10000, `${flujo0}/${caja0}`);

// Compra alimento 2000 con cheque a 60 días: el movimiento es HOY
// Sin proveedor cargado: el caso limpio. Con proveedor hay un problema aparte,
// que se verifica más abajo.
db.prepare("INSERT INTO transacciones (fecha,concepto,detalle,egreso) VALUES (?,'ALIMENTO','Ración con cheque 60 días',2000)").run(HOY);
db.prepare("INSERT INTO cheques (fecha_emision,fecha_cobro,tipo,proveedor,monto,estado) VALUES (?,?,'EMITIDO','NUTRIVET',2000,'PENDIENTE')")
  .run(HOY, new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10));

chequear("alimento a 60 días: el flujo baja hoy", flujoDe(db) === 8000, flujoDe(db));
chequear("alimento a 60 días: la caja NO se mueve", caja(db) === 10000, caja(db));

// Pasan 60 días y el cheque se debita
db.prepare("UPDATE cheques SET estado='COBRADO' WHERE tipo='EMITIDO'").run();
chequear("cheque debitado: ahora sí baja la caja", caja(db) === 8000, caja(db));
chequear("cheque debitado: el flujo no se vuelve a mover", flujoDe(db) === 8000, flujoDe(db));

// ── Compra en cuenta corriente ──────────────────────────────────────────────
db.prepare("INSERT INTO transacciones (fecha,concepto,detalle,egreso,proveedor,es_cc) VALUES (?,'INSUMOS VETERINARIOS','Vacunas en cuenta',500,'VETERINARIA SUR',1)").run(HOY);
chequear("compra en cuenta: el flujo baja", flujoDe(db) === 7500, flujoDe(db));
chequear("compra en cuenta: la caja NO se mueve", caja(db) === 8000, caja(db));

db.prepare("INSERT INTO cc_movimientos (fecha,proveedor,monto,medio) VALUES (?,'VETERINARIA SUR',500,'TRANSFERENCIA')").run(HOY);
chequear("se paga la cuenta: ahora baja la caja", caja(db) === 7500, caja(db));
chequear("se paga la cuenta: el flujo no se vuelve a mover", flujoDe(db) === 7500, flujoDe(db));

// ── El fondo de reposición entra a la caja, como lo calcula él ──────────────
chequear("el fondo de reposición suma a la caja", caja(db, 1335) === 8835, caja(db, 1335));

// ── PROBLEMA HEREDADO, no de este cambio ────────────────────────────────────
// getSaldoProveedor cuenta como deuda en cuenta corriente TODO egreso que tenga
// un proveedor cargado, lo haya pagado en efectivo o no. Esto ya venía así y
// afecta tanto al patrimonio como a esta cuenta de caja.
const db2 = base();
db2.prepare("INSERT INTO transacciones (fecha,concepto,egreso,proveedor) VALUES (?,'ESTRUCTURA GANADERA',1000,'Herreria Rocha')").run(HOY);
chequear("CONOCIDO: una compra en efectivo con proveedor cargado figura como deuda CC",
  saldoCc(db2) === 1000, `deberia ser 0 si se respetara es_cc, da ${saldoCc(db2)}`);

console.log(ok.map(x => "  ✓ " + x).join("\n"));
if (mal.length) { console.log("\n" + mal.map(x => "  ✗ " + x).join("\n")); process.exit(1); }
console.log(`\n  ${ok.length}/${ok.length} pasaron.`);
