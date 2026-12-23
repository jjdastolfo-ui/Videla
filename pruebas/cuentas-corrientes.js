// Se corre con: node pruebas/todo.js  (o node pruebas/cuentas-corrientes.js)
//
// Un pago a proveedor se podía cargar y no se podía corregir: cc_movimientos
// tenía un INSERT y ningún UPDATE ni DELETE. Un monto mal tipeado dejaba el
// saldo del proveedor mal para siempre.
//
// El caso que se prueba es el real: compras a cuenta durante meses, pagos
// parciales, y uno de esos pagos cargado mal.
const RAIZ = require("path").join(__dirname, "..");
const fs = require("fs");
const Database = require("better-sqlite3");

const src = fs.readFileSync(RAIZ + "/server.js", "utf8");
const kg = src.includes("ingreso_kg REAL DEFAULT 0");

function base() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE transacciones (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, concepto TEXT,
      detalle TEXT, ingreso REAL DEFAULT 0, egreso REAL DEFAULT 0, proveedor TEXT, es_cc INTEGER DEFAULT 0, fuente TEXT);
    CREATE TABLE cc_movimientos (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, proveedor TEXT,
      monto REAL, medio TEXT, notas TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE cuentas_corrientes (id INTEGER PRIMARY KEY AUTOINCREMENT, proveedor TEXT, notas TEXT,
      created_at TEXT DEFAULT (datetime('now')));`);
  db.prepare("INSERT INTO cuentas_corrientes (proveedor,notas) VALUES ('DIEGO PIOLI','Cuenta corriente')").run();
  db.prepare("INSERT INTO cuentas_corrientes (proveedor,notas) VALUES ('ZAMBRANO Y CIA','Insumos')").run();
  const c = db.prepare("INSERT INTO transacciones (fecha,concepto,detalle,egreso,proveedor) VALUES (?,?,?,?,'DIEGO PIOLI')");
  c.run("2026-04-07", "ALIMENTACION RECRIA", "Alimento", 3490);
  c.run("2026-07-22", "ALIMENTACION RECRIA", "Alimento balanceado", 1850);
  c.run("2026-10-27", "ESTRUCTURA GANADERA", "Postes y bebederos", 678.8);
  return db;
}

// Saca las funciones y los handlers reales del server
function motor(db) {
  const i1 = src.indexOf("function getSaldoProveedor(");
  const i2 = src.indexOf("  // ── CORREGIR PAGOS DE CUENTA CORRIENTE");
  const i3 = src.indexOf("  // ── INVERSORES: PAGOS, CORRECCIONES Y VUELTA ATRÁS");
  if (i1 < 0 || i2 < 0 || i3 < 0) throw new Error("no pude ubicar el código en server.js");
  let j = i1, d = 0, ab = false;
  while (j < src.length) { if (src[j] === "{") { d++; ab = true; } else if (src[j] === "}") { d--; if (ab && d === 0) break; } j++; }
  const saldoFn = src.slice(i1, j + 1);
  const handlers = src.slice(i2, i3);
  const fmt = n => Number(n || 0).toLocaleString("es-AR");
  return new Function("db", "fmt", saldoFn + "\nreturn function(accion){\n" + handlers + "\nreturn '(sin handler)';\n};")(db, fmt);
}

const ok = [], mal = [];
const chequear = (t, c, d) => (c ? ok : mal).push(t + (c ? "" : "  ← " + d));

const db = base();
const correr = motor(db);
const saldo = p => {
  const compras = db.prepare("SELECT COALESCE(SUM(egreso),0) t FROM transacciones WHERE LOWER(proveedor)=LOWER(?) AND concepto != 'PAGO CUENTA CORRIENTE'").get(p).t;
  const pagos = db.prepare("SELECT COALESCE(SUM(monto),0) t FROM cc_movimientos WHERE LOWER(proveedor)=LOWER(?)").get(p).t;
  return Math.round((compras - pagos) * 100) / 100;
};

chequear("arranque: debe las tres compras", saldo("DIEGO PIOLI") === 6018.8, saldo("DIEGO PIOLI"));

// Se carga un pago con el monto mal: 5000 en vez de 4000
db.prepare("INSERT INTO cc_movimientos (fecha,proveedor,monto,medio) VALUES ('2026-11-10','DIEGO PIOLI',5000,'TRANSFERENCIA')").run();
chequear("con el pago mal cargado el saldo queda mal", saldo("DIEGO PIOLI") === 1018.8, saldo("DIEGO PIOLI"));

// ── CORREGIR EL MONTO ───────────────────────────────────────────────────────
const r1 = correr({ accion: "editar_pago_cc", id: 1, monto: 4000 });
chequear("corrige el monto del pago", saldo("DIEGO PIOLI") === 2018.8, `${saldo("DIEGO PIOLI")} · ${String(r1).slice(0, 60)}`);
chequear("avisa que el flujo de caja no se mueve", /flujo de caja no se mueve/.test(String(r1)), String(r1).slice(0, 70));

// ── CORREGIR LA FECHA ───────────────────────────────────────────────────────
correr({ accion: "editar_pago_cc", id: 1, fecha: "2026-11-12" });
chequear("corrige la fecha", db.prepare("SELECT fecha f FROM cc_movimientos WHERE id=1").get().f === "2026-11-12");

// ── PAGO CARGADO AL PROVEEDOR EQUIVOCADO ────────────────────────────────────
const antesZ = saldo("ZAMBRANO Y CIA");
correr({ accion: "editar_pago_cc", id: 1, proveedor: "ZAMBRANO Y CIA" });
chequear("mover el pago de proveedor devuelve la deuda al primero", saldo("DIEGO PIOLI") === 6018.8, saldo("DIEGO PIOLI"));
chequear("y se la descuenta al segundo", saldo("ZAMBRANO Y CIA") === antesZ - 4000, saldo("ZAMBRANO Y CIA"));
correr({ accion: "editar_pago_cc", id: 1, proveedor: "DIEGO PIOLI" });

// ── DESHACER ────────────────────────────────────────────────────────────────
const r2 = correr({ accion: "borrar_pago_cc", id: 1 });
chequear("deshace el pago y vuelve a deber todo", saldo("DIEGO PIOLI") === 6018.8, saldo("DIEGO PIOLI"));
chequear("no queda el pago cargado", db.prepare("SELECT COUNT(*) n FROM cc_movimientos").get().n === 0);

// ── GUARDAS ─────────────────────────────────────────────────────────────────
chequear("avisa si el pago no existe", String(correr({ accion: "editar_pago_cc", id: 999, monto: 1 })).startsWith("❌"));
chequear("no acepta monto cero ni negativo",
  String(correr({ accion: "editar_pago_cc", id: 1, monto: -5 })).startsWith("❌"));
db.prepare("INSERT INTO cc_movimientos (fecha,proveedor,monto,medio) VALUES ('2026-11-10','DIEGO PIOLI',1000,'EFECTIVO')").run();
const idp = db.prepare("SELECT MAX(id) i FROM cc_movimientos").get().i;
chequear("no deja mover el pago a un proveedor que no existe",
  String(correr({ accion: "editar_pago_cc", id: idp, proveedor: "NO EXISTE SRL" })).startsWith("❌"));
chequear("pide decir qué cambiar", String(correr({ accion: "editar_pago_cc", id: idp })).startsWith("❌"));

// ── RENOMBRAR UN PROVEEDOR ARRASTRA TODO ────────────────────────────────────
const r3 = correr({ accion: "editar_proveedor", proveedor: "DIEGO PIOLI", nombre: "PIOLI DIEGO" });
chequear("renombrar arrastra compras y pagos", saldo("PIOLI DIEGO") === 5018.8, `${saldo("PIOLI DIEGO")} · ${String(r3).slice(0, 60)}`);
chequear("no queda nada con el nombre viejo",
  db.prepare("SELECT COUNT(*) n FROM transacciones WHERE proveedor='DIEGO PIOLI'").get().n === 0 &&
  db.prepare("SELECT COUNT(*) n FROM cc_movimientos WHERE proveedor='DIEGO PIOLI'").get().n === 0);
chequear("no deja renombrar a uno que ya existe",
  String(correr({ accion: "editar_proveedor", proveedor: "PIOLI DIEGO", nombre: "ZAMBRANO Y CIA" })).startsWith("❌"));

// ── BORRAR UN PROVEEDOR CON MOVIMIENTOS NO SE PUEDE ─────────────────────────
const r4 = correr({ accion: "borrar_proveedor", proveedor: "PIOLI DIEGO" });
chequear("no deja borrar un proveedor con movimientos", String(r4).startsWith("❌"), String(r4).slice(0, 70));
chequear("y explica por qué", /huérfanos|dejalo en cero/.test(String(r4)), String(r4).slice(0, 90));
chequear("sí deja borrar uno sin movimientos",
  String(correr({ accion: "borrar_proveedor", proveedor: "ZAMBRANO Y CIA" })).startsWith("🗑️"));

console.log(ok.map(x => "  ✓ " + x).join("\n"));
if (mal.length) { console.log("\n" + mal.map(x => "  ✗ " + x).join("\n")); process.exit(1); }
console.log(`\n  ${ok.length}/${ok.length} pasaron.`);
