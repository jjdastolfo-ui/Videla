// Se corre con: node pruebas/todo.js  (o node pruebas/prompt.js)
//
// VIDELA LLEVA KG DE CARNE, NO DÓLARES. Eso no es un detalle de formato: es la
// unidad en la que está toda la contabilidad de este campo. Si el bot alguna vez
// recibe el texto de moneda de Improlux, va a razonar en dólares sobre números
// que son pesos, y las respuestas van a estar mal sin que nada se rompa.
//
// Por eso Videla arma su propio contexto y del módulo compartido toma SOLO el
// catálogo de acciones. Esta prueba vigila esa frontera.
const RAIZ = require("path").join(__dirname, "..");
const fs = require("fs");
const Database = require("better-sqlite3");

const db = new Database(":memory:");
db.exec(`
  CREATE TABLE transacciones (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT, concepto TEXT,
    detalle TEXT, ingreso REAL DEFAULT 0, egreso REAL DEFAULT 0,
    ingreso_kg REAL DEFAULT 0, egreso_kg REAL DEFAULT 0, precio_mag REAL, semana_mag TEXT,
    proveedor TEXT, es_cc INTEGER DEFAULT 0, fuente TEXT);
  CREATE TABLE stock_productos (id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT, categoria TEXT,
    unidad TEXT, cantidad REAL, precio_unitario REAL);
  CREATE TABLE lotes (id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT, hectareas REAL, ha_sembrables REAL);
  CREATE TABLE ordenes_trabajo (id INTEGER PRIMARY KEY AUTOINCREMENT, numero INTEGER, anio INTEGER,
    lote TEXT, titulo TEXT, estado TEXT, hectareas REAL, total_planificado REAL, total_ejecutado REAL);
`);
db.prepare("INSERT INTO transacciones (fecha,concepto,egreso,egreso_kg,precio_mag) VALUES ('2026-12-01','ALIMENTO',1200000,480,2500)").run();

const promptBot = require(RAIZ + "/prompt.js");
const deps = {
  db, promptBot,
  eventos: { ACCIONES: "[ACC-EV]", INSTRUCCIONES: "[INS-EV]",
             resumen: () => ({ lluvia: { mes: 45, anio: 820, ultima: null, alerta_seca: null } }) },
  cheques: { ACCIONES: "[ACC-CH]" },
  FILTRO_OPERATIVO: "1=1",
  CATEGORIAS: ["ALIMENTACION CRIA", "COMBUSTIBLE CAMPO", "OTROS"],
  fmt: n => Number(n || 0).toLocaleString("es-AR"),
  fmtKg: n => Number(n || 0).toLocaleString("es-AR") + " kg",
  getTipoCambio: async () => 2500,
  getPrecioReferencia: async () => ({ precio: 2500, semana: "2026-W51" }),
  getUltimasTransacciones: () => [{ fecha: "2026-12-01", concepto: "ALIMENTO", egreso: 1200000, egreso_kg: 480 }],
  getResumenCuentasCorrientes: () => [{ proveedor: "NUTRIVET", saldo: 1806260 }],
  getChequesPendientes: () => [],
  getInversoresActivos: () => [],
  calcularDeudaInversor: () => 0,
  getCicloActual: () => ({ ciclo: "26/27" }),
  getInformeCiclo: () => ({ ciclo: { label: "2026/27" }, totalEgresos: 1, totalIngresos: 2,
                            totalMovimientos: 3, rows: [{ concepto: "ALIMENTO", total_egreso: 42000 }] }),
  getDetalleCuentasParaBot: () => [{ proveedor: "NUTRIVET", compras: 5000000, pagos: 3193740, saldo: 1806260 }]
};

// Saca buildContexto del server tal como está y lo corre
function contexto() {
  const s = fs.readFileSync(RAIZ + "/server.js", "utf8");
  const m = s.match(/^(?:async )?function buildContexto\s*\(/m);
  let i = m.index, d = 0, j = i, abierto = false;
  while (j < s.length) {
    if (s[j] === "{") { d++; abierto = true; }
    else if (s[j] === "}") { d--; if (abierto && d === 0) break; }
    j++;
  }
  const n = Object.keys(deps);
  return new Function(...n, s.slice(i, j + 1) + "\nreturn buildContexto;")(...n.map(k => deps[k]))();
}

const ok = [], mal = [];
const chequear = (t, c, d) => (c ? ok : mal).push(t + (c ? "" : "  ← " + d));

(async () => {
  const p = await contexto();

  chequear("el bot recibe su contexto", p.length > 5000, `solo ${p.length} caracteres`);

  // ── LA FRONTERA ───────────────────────────────────────────────────────────
  chequear("Videla habla de KG CARNE", p.includes("KG CARNE"), "perdió la unidad de valor");
  chequear("Videla está en PESOS ARGENTINOS (ARS)", p.includes("PESOS ARGENTINOS (ARS)"), "perdió la moneda");
  chequear("Videla usa el índice MAG", p.includes("MAG"), "perdió la referencia de precio");
  chequear("Videla NO habla de dólares ni USD", !/DÓLARES|dólares|USD/.test(p),
    "SE LE COLÓ LA MONEDA DE IMPROLUX — las cuentas del bot van a salir mal");
  chequear("Videla NO menciona el TC del BROU", !/BROU/.test(p), "quedó el banco uruguayo, que acá no aplica");

  // ── EL CATÁLOGO COMPARTIDO LLEGA, Y LLEGA LIMPIO ──────────────────────────
  for (const acc of ["pago_parcial_inversor", "editar_inversor", "borrar_inversor", "deshacer_pago_inversor"])
    chequear(`el bot sabe que existe ${acc}`, p.includes(acc), "no llegó el catálogo compartido");

  chequear("el catálogo compartido no trae moneda de nadie",
    !/DÓLARES|dólares|USD|BROU|KG CARNE/.test(promptBot.ACCIONES_COMUNES),
    "alguien metió moneda en el archivo compartido: eso contamina a los tres sistemas");

  console.log(ok.map(x => "  ✓ " + x).join("\n"));
  if (mal.length) { console.log("\n" + mal.map(x => "  ✗ " + x).join("\n")); process.exit(1); }
  console.log(`\n  ${ok.length}/${ok.length} pasaron.`);
})();
