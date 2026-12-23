// Se corre con: node pruebas/todo.js  (o node pruebas/rutas.js)
//
// Las 70 rutas compartidas salieron de server.js a rutas.js. Si el módulo deja
// de registrar alguna, el tablero pide un endpoint que ya no existe y muestra
// un error sin explicación. Esta prueba las cuenta antes de que eso pase.
//
// También verifica que no se registren dos veces (quedarían duplicadas si
// alguien vuelve a pegar un bloque en server.js sin sacarlo del módulo).
const RAIZ = require("path").join(__dirname, "..");
const express = require("express");
const montar = require(RAIZ + "/rutas.js");

// Un "app" de mentira que solo anota qué rutas le registran
const registradas = [];
const falsoApp = {};
for (const m of ["get", "post", "put", "delete"])
  falsoApp[m] = (ruta) => registradas.push(`${m.toUpperCase()} ${ruta}`);

// Las dependencias: no se usan al registrar, solo al atender un pedido.
const nada = () => {};
const deps = new Proxy({ db: { prepare: () => ({ all: () => [], get: () => ({}), run: () => ({}) }), exec: nada } },
  { get: (t, k) => (k in t ? t[k] : nada) });

const ok = [], mal = [];
const chequear = (t, c, d) => (c ? ok : mal).push(t + (c ? "" : "  ← " + d));

montar(falsoApp, deps);

chequear(`registra las 70 rutas compartidas`, registradas.length === 70, `registró ${registradas.length}`);

const repetidas = registradas.filter((r, i) => registradas.indexOf(r) !== i);
chequear("ninguna ruta queda registrada dos veces", repetidas.length === 0, repetidas.join(", "));

// Las que el tablero usa sí o sí: si falta una de estas, se rompe una pantalla
for (const r of ["GET /api/ganado", "GET /api/ordenes", "GET /api/diario", "POST /webhook",
                 "POST /api/patrimonio/snapshot", "GET /api/ndvi-ranking", "GET /api/lotes/:id/ndvi"])
  chequear(`está ${r}`, registradas.includes(r), "no se registró");

// Y que el server de este repo no las haya vuelto a declarar por su cuenta
const fs = require("fs");
const server = fs.readFileSync(RAIZ + "/server.js", "utf8");
const duplicadas = registradas.filter(r => {
  const [m, ruta] = r.split(" ");
  return new RegExp(`^app\\.${m.toLowerCase()}\\(\\s*"${ruta.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "m").test(server);
});
chequear("server.js no vuelve a declarar ninguna compartida", duplicadas.length === 0,
  `declaradas dos veces: ${duplicadas.join(", ")}`);

console.log(ok.map(x => "  ✓ " + x).join("\n"));
if (mal.length) { console.log("\n" + mal.map(x => "  ✗ " + x).join("\n")); process.exit(1); }
console.log(`\n  ${ok.length}/${ok.length} pasaron.`);
