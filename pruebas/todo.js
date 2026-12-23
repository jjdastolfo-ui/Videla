// ─────────────────────────────────────────────────────────────────────────────
// CORRER ESTO ANTES DE SUBIR CUALQUIER CAMBIO:   node pruebas/todo.js
//
// Son las reglas de plata que ya se rompieron alguna vez y no queremos que se
// vuelvan a romper. Cada una nació de un error real:
//
//   caja-y-flujo        una venta a 60 días movía la caja de hoy
//   movimientos-futuros el patrimonio contaba plata que todavía no entró
//   cheques             pedía el precio MAG en sistemas que no llevan kg
//   prompt              el texto del bot quedó distinto entre sistemas
//
// No prueban que el servidor arranque: prueban que las cuentas den bien. Si una
// falla, el número que te va a mostrar el tablero está mal.
// ─────────────────────────────────────────────────────────────────────────────
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const archivos = fs.readdirSync(dir)
  .filter(f => f.endsWith(".js") && f !== "todo.js")
  .sort();

let fallaron = [];
for (const f of archivos) {
  process.stdout.write(`\n── ${f.replace(".js", "")} ${"─".repeat(Math.max(0, 56 - f.length))}\n`);
  try {
    const out = execFileSync(process.execPath, [path.join(dir, f)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    process.stdout.write(out.split("\n").filter(l => l.trim()).slice(-3).join("\n") + "\n");
  } catch (e) {
    const salida = (e.stdout || "") + (e.stderr || "");
    process.stdout.write(salida.trim().split("\n").slice(-12).join("\n") + "\n");
    fallaron.push(f);
  }
}

console.log("\n" + "═".repeat(60));
if (fallaron.length) {
  console.log(`FALLARON ${fallaron.length} de ${archivos.length}: ${fallaron.join(", ")}`);
  console.log("NO subas esto hasta entender por qué.");
  process.exit(1);
}
console.log(`Las ${archivos.length} pruebas pasaron. Se puede subir.`);
