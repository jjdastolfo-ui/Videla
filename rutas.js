// ─────────────────────────────────────────────────────────────────────────────
// LAS RUTAS QUE LOS TRES SISTEMAS TIENEN IGUALES
//
// Son 70 endpoints que estaban copiados palabra por palabra en los tres
// server.js: el ganado, las órdenes de trabajo, los laboreos, el stock, los
// bienes, el NDVI satelital, el webhook de WhatsApp. 46 KB por sistema.
//
// Que estuvieran copiados significaba que un arreglo en uno no llegaba a los
// otros salvo que alguien se acordara de repetirlo tres veces. Lo mismo que ya
// pasó con el prompt.
//
// Lo que NO está acá son las rutas propias de cada sistema: el tipo de cambio
// de Improlux, el precio MAG de Videla, los informes en PDF de cada uno. Esas
// siguen en su server.js, porque son distintas de verdad.
//
// Antes de mover nada se verificó que ninguna de las 97 rutas pueda robarle el
// pedido a otra: no hay dos del mismo método que matcheen la misma URL, así
// que el orden en que se registran no cambia qué contesta cada una.
//
// Las funciones que necesitan se las pasa el server en "deps": acá no se
// decide de dónde salen los datos, solo se atienden los pedidos.
// ─────────────────────────────────────────────────────────────────────────────

module.exports = function montar(app, deps) {
  const { db, CATEGORIAS, DB_SCHEMA, TWILIO_NUMBER, uso, fmt,
    calcBien, calcularDeudaInversor, comprarInsumo, consultarDB, ejecutarAccion,
    entradaStock, enviarInformeMensualWhatsApp, enviarWhatsApp, getCicloActual,
    getCopernicusToken, getDetalleCuentaCorriente, getIGU, getInformeCiclo,
    getInformeMensual, getOrdenDetalle, getPatrimonioActual, getSaldoProveedor,
    getStockValorizado, logCambioOrden, parseCiclo, procesarMensaje,
    recalcularOrden, recalcularTotalLaboreo, salidaStock } = deps;

  app.get("/api/uso", (req, res) => {
    if (!uso) return res.status(503).json({ error: "uso.js no está disponible" });
    try { res.json(uso.resumen(db, { desde: req.query.desde, hasta: req.query.hasta })); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post("/api/consultar", (req, res) => {
    try {
      const sql = req.body && (req.body.sql || (req.body.accion && req.body.accion.sql));
      if (!sql) return res.json({ esquema: DB_SCHEMA, categorias: CATEGORIAS, hoy: new Date().toISOString().slice(0,10) });
      const salida = consultarDB({ sql });
      const datos = typeof salida === "string" ? JSON.parse(salida) : salida;
      if (datos && datos.error) return res.status(400).json(datos);
      res.json(datos);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get("/api/consultar", (req, res) => {
    if (req.query.sql) {
      try {
        const salida = consultarDB({ sql: req.query.sql });
        const datos = typeof salida === "string" ? JSON.parse(salida) : salida;
        if (datos && datos.error) return res.status(400).json(datos);
        return res.json(datos);
      } catch (e) { return res.status(500).json({ error: e.message }); }
    }
    res.json({ esquema: DB_SCHEMA, categorias: CATEGORIAS, hoy: new Date().toISOString().slice(0,10) });
  });

  app.post("/api/ejecutar-accion", async (req, res) => {
    try {
      const accion = req.body.accion || req.body;
      if (!accion || !accion.accion) return res.status(400).json({ error: "Falta la acción" });
      const respuesta = await ejecutarAccion(accion);
      res.json({ respuesta });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/webhook-interno", async (req, res) => {
    try {
      const body = (req.body.Body || "").trim();
      const respuesta = await procesarMensaje(body, null, null);
      res.json({ respuesta });
    } catch(err) {
      console.error("Error webhook-interno:", err);
      res.json({ respuesta: "❌ Error interno. Intentá de nuevo." });
    }
  });

  app.post("/webhook", async (req, res) => {
    // Ack inmediato: Twilio corta a los ~15s, así que respondemos vacío y contestamos por API.
    res.type("text/xml").send("<Response></Response>");

    const to   = req.body.From;              // usuario que escribió
    const from = req.body.To || TWILIO_NUMBER; // número del bot (formato whatsapp:+...)
    try {
      const body      = (req.body.Body || "").trim();
      const numMedia  = parseInt(req.body.NumMedia || "0");
      const mediaUrl  = numMedia > 0 ? req.body.MediaUrl0 : null;
      const mediaType = numMedia > 0 ? (req.body.MediaContentType0 || "") : null;
      const respuesta = await procesarMensaje(body, mediaUrl, mediaType, "whatsapp");
      await enviarWhatsApp(from, to, respuesta);
    } catch(err) {
      console.error("Error webhook:", err);
      try { await enviarWhatsApp(from, to, "❌ Ocurrió un error. Intentá de nuevo."); } catch(_) {}
    }
  });

  app.post("/api/importar", (req, res) => {
    const { transacciones } = req.body;
    if (!Array.isArray(transacciones)) return res.status(400).json({ error: 'Formato inválido' });
  
    let ok = 0, errores = 0;
    const stmt = db.prepare(`
      INSERT INTO transacciones (fecha, concepto, detalle, ingreso, egreso, proveedor, tc, fuente)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
  
    for (const t of transacciones) {
      try {
        stmt.run(
          t.fecha || new Date().toISOString().slice(0,10),
          t.concepto || '',
          t.detalle || '',
          parseFloat(t.ingreso) || 0,
          parseFloat(t.egreso) || 0,
          t.proveedor || '',
          t.tc || null,
          t.fuente || 'historico'
        );
        ok++;
      } catch(e) { errores++; }
    }
    res.json({ ok, errores, total: transacciones.length });
  });

  app.get("/api/transacciones", (req, res) => {
    const limite = parseInt(req.query.limite) || 100;
    const rows = db.prepare("SELECT * FROM transacciones ORDER BY fecha DESC, created_at DESC LIMIT ?").all(limite);
    // "futuro" marca lo que todavía no venció, para que el tablero lo pinte
    // distinto. El día que llega la fecha deja de serlo solo, sin tocar nada.
    const hoyISO = new Date().toISOString().slice(0, 10);
    res.json(rows.map(r => ({ ...r, futuro: String(r.fecha || "") > hoyISO })));
  });

  app.get("/api/cc_movimientos", (req, res) => {
    const proveedor = req.query.proveedor;
    if (proveedor) {
      const detalle = getDetalleCuentaCorriente(proveedor);
      const saldo = getSaldoProveedor(proveedor);
      res.json({ proveedor, saldo, movimientos: detalle });
    } else {
      const movs = db.prepare("SELECT * FROM cc_movimientos ORDER BY fecha DESC, created_at DESC LIMIT 100").all();
      res.json(movs);
    }
  });

  app.get("/api/cheques", (req, res) => {
    const rows = db.prepare("SELECT * FROM cheques ORDER BY fecha_cobro ASC").all();
    res.json(rows);
  });

  app.get("/api/inversores", (req, res) => {
    const rows = db.prepare("SELECT * FROM inversores ORDER BY inversor").all();
    const conDeuda = rows.map(i => ({ ...i, deuda_calculada: calcularDeudaInversor(i) }));
    res.json(conDeuda);
  });

  app.post("/api/presupuestos", (req, res) => {
    const { ciclo, concepto, monto_anual } = req.body;
    const cicloObj = parseCiclo(ciclo || getCicloActual().ciclo);
    if (!cicloObj || !concepto || !monto_anual) return res.status(400).json({ error: "Faltan datos" });

    db.prepare(`
      INSERT INTO presupuestos (ciclo, concepto, monto_anual)
      VALUES (?, ?, ?)
      ON CONFLICT(ciclo, concepto) DO UPDATE SET monto_anual = excluded.monto_anual
    `).run(cicloObj.ciclo, concepto.toUpperCase(), parseFloat(monto_anual));

    res.json({ ok: true, ciclo: cicloObj.label, concepto: concepto.toUpperCase(), monto_anual: parseFloat(monto_anual) });
  });

  app.post("/api/presupuestos/bulk", (req, res) => {
    const { ciclo, presupuestos } = req.body;
    const cicloObj = parseCiclo(ciclo || getCicloActual().ciclo);
    if (!cicloObj || !Array.isArray(presupuestos)) return res.status(400).json({ error: "Datos inválidos" });

    const stmt = db.prepare(`
      INSERT INTO presupuestos (ciclo, concepto, monto_anual)
      VALUES (?, ?, ?)
      ON CONFLICT(ciclo, concepto) DO UPDATE SET monto_anual = excluded.monto_anual
    `);

    let ok = 0;
    for (const p of presupuestos) {
      if (p.concepto && p.monto_anual) {
        stmt.run(cicloObj.ciclo, p.concepto.toUpperCase(), parseFloat(p.monto_anual));
        ok++;
      }
    }
    res.json({ ok, ciclo: cicloObj.label });
  });

  app.delete("/api/presupuestos/:id", (req, res) => {
    db.prepare("DELETE FROM presupuestos WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/bienes", (req, res) => {
    const campo = req.query.campo;
    const rows = campo
      ? db.prepare("SELECT * FROM bienes_muebles WHERE activo = 1 AND campo = ? ORDER BY valor_compra DESC").all(campo)
      : db.prepare("SELECT * FROM bienes_muebles WHERE activo = 1 ORDER BY valor_compra DESC").all();
    res.json(rows.map(calcBien));
  });

  app.put("/api/bienes/:id", (req, res) => {
    const b = db.prepare("SELECT * FROM bienes_muebles WHERE id = ?").get(req.params.id);
    if (!b) return res.status(404).json({ error: "No encontrado" });
    const { nombre, categoria, valor_compra, fecha_compra, vida_util_anios, valor_residual, notas } = req.body;
    db.prepare(`UPDATE bienes_muebles SET nombre=?, categoria=?, valor_compra=?, fecha_compra=?, vida_util_anios=?, valor_residual=?, notas=? WHERE id=?`)
      .run(nombre ?? b.nombre, categoria ?? b.categoria, valor_compra !== undefined ? parseFloat(valor_compra) : b.valor_compra,
        fecha_compra ?? b.fecha_compra, vida_util_anios !== undefined ? parseFloat(vida_util_anios) : b.vida_util_anios,
        valor_residual !== undefined ? parseFloat(valor_residual) : b.valor_residual, notas ?? b.notas, req.params.id);
    res.json({ ok: true });
  });

  app.delete("/api/bienes/:id", (req, res) => {
    db.prepare("DELETE FROM bienes_muebles WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/bienes/amortizar", (req, res) => {
    const cicloObj = parseCiclo(req.body.ciclo || getCicloActual('productivo').ciclo, 'productivo');
    if (!cicloObj) return res.status(400).json({ error: "Ciclo inválido" });
    const hoy = new Date().toISOString().slice(0, 10);
    let fecha = cicloObj.fecha_hasta < hoy ? cicloObj.fecha_hasta : hoy;
    if (fecha.endsWith('-02-29')) fecha = fecha.replace('-02-29', '-02-28');

    const bienes = db.prepare("SELECT * FROM bienes_muebles WHERE activo = 1").all().map(calcBien);
    const yaHechos = new Set(db.prepare("SELECT bien_id FROM amortizaciones WHERE ciclo = ?").all(cicloObj.ciclo).map(r => r.bien_id));

    let saltados = 0;
    const elegibles = [];
    for (const b of bienes) {
      if (yaHechos.has(b.id)) { saltados++; continue; }
      if (b.amort_anual <= 0) continue;
      if (b.fecha_compra && b.fecha_compra > cicloObj.fecha_hasta) continue;   // el bien no existía en ese ciclo
      if (b.totalmente_amortizado) continue;                                    // ya llegó a valor residual
      elegibles.push(b);
    }
    const total = Math.round(elegibles.reduce((s, b) => s + b.amort_anual, 0) * 100) / 100;

    let creados = 0;
    if (elegibles.length > 0) {
      // UN solo item consolidado en Movimientos por todo el ciclo
      const detalle = `Depreciación maquinaria · ciclo ${cicloObj.ciclo} (${elegibles.length} bien${elegibles.length > 1 ? 'es' : ''})`;
      const t = db.prepare(`INSERT INTO transacciones (fecha, concepto, detalle, ingreso, egreso, proveedor, tc, fuente)
        VALUES (?, 'AMORTIZACION MAQUINARIA', ?, 0, ?, '', 0, 'amortizacion')`).run(fecha, detalle, total);
      const insA = db.prepare("INSERT OR IGNORE INTO amortizaciones (bien_id, ciclo, monto, transaccion_id, fecha) VALUES (?, ?, ?, ?, ?)");
      for (const b of elegibles) insA.run(b.id, cicloObj.ciclo, b.amort_anual, t.lastInsertRowid, fecha);
      creados = elegibles.length;
    }
    res.json({ ok: true, ciclo: cicloObj.ciclo, creados, total, ya_existentes: saltados });
  });

  app.get("/api/bienes/amortizaciones", (req, res) => {
    const ciclo = req.query.ciclo;
    const rows = ciclo
      ? db.prepare("SELECT a.*, b.nombre FROM amortizaciones a LEFT JOIN bienes_muebles b ON b.id=a.bien_id WHERE a.ciclo=? ORDER BY a.created_at DESC").all(ciclo)
      : db.prepare("SELECT a.*, b.nombre FROM amortizaciones a LEFT JOIN bienes_muebles b ON b.id=a.bien_id ORDER BY a.created_at DESC").all();
    res.json(rows);
  });

  app.post("/api/bienes/reemplazar", (req, res) => {
    const { viejo_id, valor_venta, fecha_reemplazo, nuevo } = req.body;
    const viejo = db.prepare("SELECT * FROM bienes_muebles WHERE id = ?").get(viejo_id);
    if (!viejo) return res.status(404).json({ error: "No encontré el bien a reemplazar" });
    if (!nuevo || !nuevo.nombre || !nuevo.valor_compra || !nuevo.fecha_compra) return res.status(400).json({ error: "Faltan datos del bien nuevo (nombre, valor y fecha)" });

    const fecha = fecha_reemplazo || new Date().toISOString().slice(0, 10);
    const valorLibro = calcBien(viejo).valor_actual;      // valor de libro del viejo hoy
    const venta = parseFloat(valor_venta) || 0;
    const perdida = Math.round((valorLibro - venta) * 100) / 100;  // >0 pérdida · <0 ganancia

    // 1) Alta del bien nuevo
    const rNuevo = db.prepare(`INSERT INTO bienes_muebles (nombre, categoria, valor_compra, fecha_compra, vida_util_anios, valor_residual, notas)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(nuevo.nombre, nuevo.categoria || '', parseFloat(nuevo.valor_compra), nuevo.fecha_compra,
        parseFloat(nuevo.vida_util_anios) || 10, parseFloat(nuevo.valor_residual) || 0, `Reemplaza a: ${viejo.nombre}`);

    // 2) Registrar la pérdida/ganancia real de la venta del viejo
    let transaccion = null;
    if (perdida > 0.01) {
      transaccion = db.prepare(`INSERT INTO transacciones (fecha, concepto, detalle, ingreso, egreso, proveedor, tc, fuente)
        VALUES (?, 'AMORTIZACION MAQUINARIA', ?, 0, ?, '', 0, 'baja_bien')`)
        .run(fecha, `Pérdida por venta de ${viejo.nombre} (valor libro $${fmt(valorLibro)} − venta $${fmt(venta)})`, perdida).lastInsertRowid;
    } else if (perdida < -0.01) {
      transaccion = db.prepare(`INSERT INTO transacciones (fecha, concepto, detalle, ingreso, egreso, proveedor, tc, fuente)
        VALUES (?, 'AMORTIZACION MAQUINARIA', ?, ?, 0, '', 0, 'baja_bien')`)
        .run(fecha, `Ganancia por venta de ${viejo.nombre} (venta $${fmt(venta)} − valor libro $${fmt(valorLibro)})`, Math.abs(perdida)).lastInsertRowid;
    }

    // 3) Baja del viejo (archivado, no borrado)
    db.prepare("UPDATE bienes_muebles SET activo = 0, fecha_baja = ?, valor_venta = ? WHERE id = ?").run(fecha, venta, viejo_id);

    res.json({
      ok: true, nuevo_id: rNuevo.lastInsertRowid,
      valor_libro: valorLibro, valor_venta: venta, perdida,
      resultado: perdida > 0.01 ? 'perdida' : (perdida < -0.01 ? 'ganancia' : 'neutro'),
      transaccion
    });
  });

  app.post("/api/proyeccion/ajuste", (req, res) => {
    const { mes, egreso_estimado, ingreso_estimado, notas } = req.body;
    if (!mes) return res.status(400).json({ error: "Falta el mes" });
    db.prepare(`INSERT INTO proyeccion_ajustes (mes, egreso_estimado, ingreso_estimado, notas, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(mes) DO UPDATE SET egreso_estimado=excluded.egreso_estimado, ingreso_estimado=excluded.ingreso_estimado, notas=excluded.notas, updated_at=datetime('now')`)
      .run(mes, egreso_estimado != null ? parseFloat(egreso_estimado) : null, ingreso_estimado != null ? parseFloat(ingreso_estimado) : null, notas || '');
    res.json({ ok: true });
  });

  app.delete("/api/proyeccion/ajuste/:mes", (req, res) => {
    db.prepare("DELETE FROM proyeccion_ajustes WHERE mes = ?").run(req.params.mes);
    res.json({ ok: true });
  });

  app.get("/api/lotes/:id/ndvi", async (req, res) => {
    try {
      const lote = db.prepare("SELECT * FROM lotes WHERE id = ?").get(req.params.id);
      if (!lote) return res.status(404).json({ error: "Lote no encontrado" });
      if (!lote.poligono) return res.status(400).json({ error: "El lote no tiene contorno dibujado" });

      const coords = JSON.parse(lote.poligono);              // [[lat,lng],...]
      // GeoJSON usa [lng,lat] y el anillo debe cerrar
      const ring = coords.map(c => [c[1], c[0]]);
      if (ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push(ring[0]);

      const dias = parseInt(req.query.dias) || 60;
      const hasta = new Date();
      const desde = new Date(hasta.getTime() - dias * 86400000);
      const iso = d => d.toISOString().slice(0, 10);

      const token = await getCopernicusToken();
      const evalscript = `//VERSION=3
  function setup(){return{input:[{bands:["B04","B08","dataMask"]}],output:[{id:"ndvi",bands:1,sampleType:"FLOAT32"},{id:"dataMask",bands:1}]}}
  function evaluatePixel(s){let ndvi=(s.B08-s.B04)/(s.B08+s.B04);return{ndvi:[ndvi],dataMask:[s.dataMask]}}`;

      const body = {
        input: {
          bounds: { geometry: { type: "Polygon", coordinates: [ring] }, properties: { crs: "http://www.opengis.net/def/crs/EPSG/0/4326" } },
          data: [{ type: "sentinel-2-l2a", dataFilter: { timeRange: { from: iso(desde) + "T00:00:00Z", to: iso(hasta) + "T23:59:59Z" }, maxCloudCoverage: 40 } }]
        },
        aggregation: {
          timeRange: { from: iso(desde) + "T00:00:00Z", to: iso(hasta) + "T23:59:59Z" },
          aggregationInterval: { of: "P5D" },
          evalscript,
          resx: 10, resy: 10
        },
        calculations: { ndvi: { statistics: { default: { percentiles: { k: [50] } } } } }
      };

      const r = await fetch("https://sh.dataspace.copernicus.eu/api/v1/statistics", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
        body: JSON.stringify(body)
      });
      const d = await r.json();
      if (!r.ok) return res.status(502).json({ error: "Error de Copernicus", detalle: d });

      // Parsear la serie: para cada intervalo con datos, el NDVI medio
      const serie = (d.data || []).map(item => {
        const st = item.outputs?.ndvi?.bands?.B0?.stats;
        return st && st.sampleCount > 0 && st.mean != null
          ? { fecha: (item.interval?.from || "").slice(0, 10), ndvi: Math.round(st.mean * 1000) / 1000 }
          : null;
      }).filter(Boolean);

      const ultimo = serie.length ? serie[serie.length - 1] : null;
      res.json({ lote: lote.nombre, ndvi_actual: ultimo ? ultimo.ndvi : null, fecha: ultimo ? ultimo.fecha : null, serie });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/ndvi-ranking", async (req, res) => {
    try {
      const campo = req.query.campo;
      const dias = parseInt(req.query.dias) || 30;
      const lotes = (campo
        ? db.prepare("SELECT * FROM lotes WHERE campo = ? AND poligono IS NOT NULL AND poligono != ''").all(campo)
        : db.prepare("SELECT * FROM lotes WHERE poligono IS NOT NULL AND poligono != ''").all());
      if (!lotes.length) return res.json({ ranking: [], sin_contorno: 0 });

      let token;
      try { token = await getCopernicusToken(); }
      catch (e) { return res.status(400).json({ error: e.message }); }

      const hasta = new Date();
      const desde = new Date(hasta.getTime() - dias * 86400000);
      const iso = d => d.toISOString().slice(0, 10);
      const evalscript = `//VERSION=3
  function setup(){return{input:[{bands:["B04","B08","dataMask"]}],output:[{id:"ndvi",bands:1,sampleType:"FLOAT32"},{id:"dataMask",bands:1}]}}
  function evaluatePixel(s){let ndvi=(s.B08-s.B04)/(s.B08+s.B04);return{ndvi:[ndvi],dataMask:[s.dataMask]}}`;

      async function ndviDe(lote) {
        try {
          const coords = JSON.parse(lote.poligono);
          const ring = coords.map(c => [c[1], c[0]]);
          if (ring.length && (ring[0][0] !== ring[ring.length-1][0] || ring[0][1] !== ring[ring.length-1][1])) ring.push(ring[0]);
          const body = {
            input: { bounds: { geometry: { type: "Polygon", coordinates: [ring] }, properties: { crs: "http://www.opengis.net/def/crs/EPSG/0/4326" } },
              data: [{ type: "sentinel-2-l2a", dataFilter: { timeRange: { from: iso(desde)+"T00:00:00Z", to: iso(hasta)+"T23:59:59Z" }, maxCloudCoverage: 40 } }] },
            aggregation: { timeRange: { from: iso(desde)+"T00:00:00Z", to: iso(hasta)+"T23:59:59Z" }, aggregationInterval: { of: "P30D" }, evalscript, resx: 10, resy: 10 },
            calculations: { ndvi: { statistics: { default: { percentiles: { k: [50] } } } } }
          };
          const r = await fetch("https://sh.dataspace.copernicus.eu/api/v1/statistics", { method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` }, body: JSON.stringify(body) });
          const d = await r.json();
          const items = (d.data || []).filter(it => it.outputs?.ndvi?.bands?.B0?.stats?.sampleCount > 0);
          const last = items.length ? items[items.length-1] : null;
          const ndvi = last ? Math.round(last.outputs.ndvi.bands.B0.stats.mean * 1000) / 1000 : null;
          return { id: lote.id, nombre: lote.nombre, hectareas: lote.hectareas || 0, ndvi, fecha: last ? (last.interval?.from||"").slice(0,10) : null };
        } catch (e) { return { id: lote.id, nombre: lote.nombre, hectareas: lote.hectareas || 0, ndvi: null, error: true }; }
      }

      // Procesar de a tandas de 4 para no saturar
      const resultados = [];
      for (let i = 0; i < lotes.length; i += 4) {
        const tanda = await Promise.all(lotes.slice(i, i+4).map(ndviDe));
        resultados.push(...tanda);
      }
      resultados.sort((a, b) => (b.ndvi ?? -1) - (a.ndvi ?? -1));
      res.json({ ranking: resultados, dias });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/campos", (req, res) => {
    const rows = db.prepare("SELECT * FROM campos WHERE activo = 1 ORDER BY orden, nombre").all();
    res.json(rows);
  });

  app.post("/api/campos", (req, res) => {
    const nombre = (req.body.nombre || '').trim().toUpperCase();
    if (!nombre) return res.status(400).json({ error: "Falta el nombre del campo" });
    try {
      const r = db.prepare("INSERT INTO campos (nombre, orden) VALUES (?, (SELECT COALESCE(MAX(orden),0)+1 FROM campos))").run(nombre);
      res.json({ id: r.lastInsertRowid, nombre });
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return res.status(400).json({ error: 'Ya existe un campo con ese nombre' });
      res.status(400).json({ error: e.message });
    }
  });

  app.get("/api/diario", (req, res) => {
    const { campo, anio } = req.query;
    let q = "SELECT * FROM diario_campo WHERE 1=1";
    const p = [];
    if (campo) { q += " AND campo = ?"; p.push(campo); }
    if (anio) { q += " AND fecha LIKE ?"; p.push(`${anio}-%`); }
    q += " ORDER BY fecha DESC, id DESC";
    const registros = db.prepare(q).all(...p);

    // Resumen de lluvias por mes (del año/campo pedido, o de todo)
    let ql = "SELECT substr(fecha,1,7) mes, COALESCE(SUM(mm),0) mm, COUNT(*) dias FROM diario_campo WHERE tipo='LLUVIA'";
    const pl = [];
    if (campo) { ql += " AND campo = ?"; pl.push(campo); }
    if (anio) { ql += " AND fecha LIKE ?"; pl.push(`${anio}-%`); }
    ql += " GROUP BY mes ORDER BY mes";
    const lluviasPorMes = db.prepare(ql).all(...pl);
    const totalMm = lluviasPorMes.reduce((s, m) => s + (m.mm || 0), 0);

    res.json({ registros, lluvias_por_mes: lluviasPorMes, total_mm: Math.round(totalMm * 10) / 10 });
  });

  app.delete("/api/diario/:id", (req, res) => {
    db.prepare("DELETE FROM diario_campo WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/patrimonio", (req, res) => {
    const actual = getPatrimonioActual();
    const historial = db.prepare("SELECT * FROM patrimonio_snapshots ORDER BY fecha, ciclo").all();
    res.json({ actual, historial });
  });

  app.post("/api/patrimonio/snapshot", (req, res) => {
    const p = getPatrimonioActual();
    const ciclo = req.body.ciclo || getCicloActual('productivo').ciclo;
    const cicloObj = parseCiclo(ciclo, 'productivo');
    const hoy = new Date().toISOString().slice(0, 10);
    let fecha = (cicloObj && cicloObj.fecha_hasta < hoy) ? cicloObj.fecha_hasta : hoy;
    if (fecha.endsWith('-02-29')) fecha = fecha.replace('-02-29', '-02-28');
    db.prepare(`INSERT INTO patrimonio_snapshots (ciclo, fecha, caja, ganado, bienes, stock, total, fondo, deuda_cheques, deuda_cc, deuda_inversores, notas)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ciclo) DO UPDATE SET fecha=excluded.fecha, caja=excluded.caja, ganado=excluded.ganado,
        bienes=excluded.bienes, stock=excluded.stock, total=excluded.total, fondo=excluded.fondo,
        deuda_cheques=excluded.deuda_cheques, deuda_cc=excluded.deuda_cc, deuda_inversores=excluded.deuda_inversores, created_at=datetime('now')`)
      .run(ciclo, fecha, p.caja, p.ganado, p.bienes, p.stock, p.total, p.fondo, p.deuda_cheques, p.deuda_cc, p.deuda_inversores, req.body.notas || '');
    res.json({ ok: true, ciclo, fecha, ...p });
  });

  app.delete("/api/patrimonio/snapshot/:id", (req, res) => {
    db.prepare("DELETE FROM patrimonio_snapshots WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/ganado", (req, res) => {
    const campo = req.query.campo;
    const igu = getIGU();
    const rows = campo
      ? db.prepare("SELECT * FROM stock_ganadero WHERE campo = ? ORDER BY registro, categoria, id").all(campo)
      : db.prepare("SELECT * FROM stock_ganadero ORDER BY registro, categoria, id").all();
    const conValor = rows.map(r => {
      const kg = r.kg_estimado || 0;
      const usaIgu = kg > 0 && igu.precio > 0;
      const valPl = usaIgu ? Math.round((r.cantidad || 0) * kg * igu.precio * 100) / 100 : Math.round((r.cantidad || 0) * (r.valor_cabeza || 0) * 100) / 100;
      const valVt = usaIgu ? Math.round((r.cantidad_venta || 0) * kg * igu.precio * 100) / 100 : Math.round((r.cantidad_venta || 0) * (r.valor_cabeza || 0) * 100) / 100;
      return {
        ...r,
        cantidad_venta: r.cantidad_venta || 0,
        valor_plantel: valPl,
        valor_venta: valVt,
        valor: valPl + valVt,
        valuado_por: usaIgu ? 'igu' : 'cabeza'
      };
    });
    res.json({ igu: igu.precio, igu_actualizado: igu.actualizado, items: conValor });
  });

  app.post("/api/ganado/igu", (req, res) => {
    const precio = parseFloat(req.body.precio);
    if (!precio || precio <= 0) return res.status(400).json({ error: "Precio IGU inválido" });
    db.prepare(`INSERT INTO config (clave, valor, updated_at) VALUES ('precio_igu', ?, datetime('now'))
      ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor, updated_at = datetime('now')`).run(String(precio));
    res.json({ ok: true, precio });
  });

  app.put("/api/ganado/:id", (req, res) => {
    const g = db.prepare("SELECT * FROM stock_ganadero WHERE id = ?").get(req.params.id);
    if (!g) return res.status(404).json({ error: "No encontrado" });
    const { categoria, registro, cantidad, cantidad_venta, kg_estimado, valor_cabeza, orden, notas } = req.body;
    db.prepare(`UPDATE stock_ganadero SET categoria=?, registro=?, cantidad=?, cantidad_venta=?, kg_estimado=?, valor_cabeza=?, orden=?, notas=?, updated_at=datetime('now') WHERE id=?`)
      .run(categoria ?? g.categoria, (registro ?? g.registro ?? 'GENERAL').toUpperCase(),
        cantidad !== undefined ? parseFloat(cantidad) : g.cantidad,
        cantidad_venta !== undefined ? parseFloat(cantidad_venta) : g.cantidad_venta,
        kg_estimado !== undefined ? parseFloat(kg_estimado) : g.kg_estimado,
        valor_cabeza !== undefined ? parseFloat(valor_cabeza) : g.valor_cabeza,
        orden !== undefined ? parseInt(orden) : g.orden, notas ?? g.notas, req.params.id);
    res.json({ ok: true });
  });

  app.delete("/api/ganado/:id", (req, res) => {
    db.prepare("DELETE FROM stock_ganadero WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/informe-ciclo", (req, res) => {
    const cicloStr = req.query.ciclo || getCicloActual().ciclo;
    const informe = getInformeCiclo(cicloStr);
    if (!informe) return res.status(400).json({ error: "Ciclo inválido" });
    res.json({
      ciclo: informe.ciclo.label,
      fecha_desde: informe.ciclo.fecha_desde,
      fecha_hasta: informe.fechaHasta,
      total_egresos: informe.totalEgresos,
      total_ingresos: informe.totalIngresos,
      total_movimientos: informe.totalMovimientos,
      categorias: informe.rows,
      presupuestos: informe.presupuestoMap
    });
  });

  app.get("/api/informe-mensual", (req, res) => {
    const anio = parseInt(req.query.anio) || new Date().getFullYear();
    const mes = parseInt(req.query.mes) || new Date().getMonth() + 1;
    const informe = getInformeMensual(anio, mes);
    res.json({
      periodo: informe.periodo,
      total_egresos: informe.totalEgresos,
      total_ingresos: informe.totalIngresos,
      categorias: informe.rows,
      presupuestos_mensualizados: informe.presupuestoMap
    });
  });

  app.post("/api/enviar-informe", async (req, res) => {
    const anio = parseInt(req.body.anio) || new Date().getFullYear();
    const mes = parseInt(req.body.mes) || new Date().getMonth();
    if (mes < 1 || mes > 12) return res.status(400).json({ error: "Mes inválido" });
    await enviarInformeMensualWhatsApp(anio, mes);
    res.json({ ok: true, mensaje: `Informe ${mes}/${anio} enviado` });
  });

  app.post("/api/lotes/:id/poligono", (req, res) => {
    const { poligono, hectareas } = req.body;
    const lote = db.prepare("SELECT * FROM lotes WHERE id = ?").get(req.params.id);
    if (!lote) return res.status(404).json({ error: "Lote no encontrado" });
    if (hectareas != null && !isNaN(parseFloat(hectareas))) {
      db.prepare("UPDATE lotes SET poligono = ?, hectareas = ? WHERE id = ?").run(poligono || null, parseFloat(hectareas), req.params.id);
    } else {
      db.prepare("UPDATE lotes SET poligono = ? WHERE id = ?").run(poligono || null, req.params.id);
    }
    res.json({ ok: true });
  });

  app.get("/api/lotes", (req, res) => {
    const campo = req.query.campo;
    const lotes = campo
      ? db.prepare("SELECT * FROM lotes WHERE campo = ? ORDER BY nombre").all(campo)
      : db.prepare("SELECT * FROM lotes ORDER BY nombre").all();
    res.json(lotes);
  });

  app.put("/api/lotes/:id", (req, res) => {
    const { nombre, hectareas, ha_sembrables, notas } = req.body;
    const l = db.prepare("SELECT * FROM lotes WHERE id=?").get(req.params.id);
    if (!l) return res.status(404).json({ error: 'Lote no encontrado' });
    db.prepare("UPDATE lotes SET nombre=?, hectareas=?, ha_sembrables=?, notas=? WHERE id=?")
      .run((nombre||l.nombre).toUpperCase(), hectareas!==undefined?(parseFloat(hectareas)||0):l.hectareas,
        ha_sembrables!==undefined?(parseFloat(ha_sembrables)||0):l.ha_sembrables, notas!==undefined?notas:l.notas, req.params.id);
    res.json({ ok: true });
  });

  app.delete("/api/lotes/:id", (req, res) => {
    db.prepare("DELETE FROM lotes WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/lotes/:nombre/historial", (req, res) => {
    const nombre = req.params.nombre.toUpperCase();
    const todas = db.prepare("SELECT * FROM ordenes_trabajo ORDER BY anio DESC, numero DESC").all();
    const delLote = todas.filter(o => (o.lote||'').toUpperCase().split(' + ').map(s=>s.trim()).includes(nombre))
      .map(o => ({ ...o, numero_display: `${o.numero}/${o.anio}` }));
    res.json(delLote);
  });

  app.get("/api/laboreos", (req, res) => {
    const { ciclo, lote, estado } = req.query;
    let q = "SELECT l.*, lt.hectareas, lt.ha_sembrables FROM laboreos l LEFT JOIN lotes lt ON lt.nombre = l.lote WHERE 1=1";
    const p = [];
    if (ciclo) { q += " AND l.ciclo = ?"; p.push(ciclo); }
    if (lote) { q += " AND LOWER(l.lote) LIKE ?"; p.push('%'+lote.toLowerCase()+'%'); }
    if (estado) { q += " AND l.estado = ?"; p.push(estado); }
    q += " ORDER BY l.ciclo DESC, l.lote";
    const laboreos = db.prepare(q).all(...p);
    // Add items to each
    const withItems = laboreos.map(lab => ({
      ...lab,
      items: db.prepare("SELECT * FROM laboreo_items WHERE laboreo_id = ? ORDER BY categoria, id").all(lab.id)
    }));
    res.json(withItems);
  });

  app.post("/api/laboreos", (req, res) => {
    const { lote, tipo, descripcion, ciclo, notas } = req.body;
    if (!lote || !tipo || !ciclo) return res.status(400).json({ error: 'Faltan campos' });
    const r = db.prepare("INSERT INTO laboreos (lote,tipo,descripcion,ciclo,estado,notas) VALUES (?,?,?,?,'PLANIFICADO',?)").run(lote.toUpperCase(), tipo.toUpperCase(), descripcion||'', ciclo, notas||'');
    res.json({ id: r.lastInsertRowid });
  });

  app.put("/api/laboreos/:id", (req, res) => {
    const { estado, fecha_ejecucion, notas, descripcion } = req.body;
    const fields = {}; 
    if (estado) fields.estado = estado;
    if (fecha_ejecucion) fields.fecha_ejecucion = fecha_ejecucion;
    if (notas !== undefined) fields.notas = notas;
    if (descripcion !== undefined) fields.descripcion = descripcion;
    if (!Object.keys(fields).length) return res.status(400).json({ error: 'Nada que actualizar' });
    const sets = Object.keys(fields).map(k => `${k}=?`).join(',');
    db.prepare(`UPDATE laboreos SET ${sets} WHERE id=?`).run(...Object.values(fields), req.params.id);
    res.json({ ok: true });
  });

  app.delete("/api/laboreos/:id", (req, res) => {
    db.prepare("DELETE FROM laboreo_items WHERE laboreo_id=?").run(req.params.id);
    db.prepare("DELETE FROM laboreos WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/laboreos/:id/items", (req, res) => {
    res.json(db.prepare("SELECT * FROM laboreo_items WHERE laboreo_id=? ORDER BY categoria,id").all(req.params.id));
  });

  app.post("/api/laboreos/:id/items", (req, res) => {
    const { categoria, descripcion, cantidad, unidad, precio_unitario } = req.body;
    if (!descripcion) return res.status(400).json({ error: 'Falta descripcion' });
    const total = (parseFloat(cantidad)||0) * (parseFloat(precio_unitario)||0);
    const r = db.prepare("INSERT INTO laboreo_items (laboreo_id,categoria,descripcion,cantidad,unidad,precio_unitario,total) VALUES (?,?,?,?,?,?,?)").run(req.params.id, categoria||'INSUMO', descripcion, parseFloat(cantidad)||0, unidad||'kg', parseFloat(precio_unitario)||0, total);
    // Recalc total
    const tot = db.prepare("SELECT COALESCE(SUM(total),0) as t FROM laboreo_items WHERE laboreo_id=?").get(req.params.id).t;
    db.prepare("UPDATE laboreos SET total_presupuestado=? WHERE id=?").run(tot, req.params.id);
    res.json({ id: r.lastInsertRowid, total });
  });

  app.put("/api/laboreos/:id/items/:itemId", (req, res) => {
    const { descripcion, cantidad, unidad, precio_unitario, categoria, ejecutado, fecha_ejecucion, notas_ejecucion } = req.body;
    const item = db.prepare("SELECT * FROM laboreo_items WHERE id=? AND laboreo_id=?").get(req.params.itemId, req.params.id);
    if (!item) return res.status(404).json({ error: 'Item no encontrado' });

    // Si solo se está ejecutando el item (no editando)
    if (ejecutado !== undefined && Object.keys(req.body).length <= 3) {
      const hoy = new Date().toISOString().slice(0,10);
      db.prepare("UPDATE laboreo_items SET ejecutado=?, fecha_ejecucion=?, notas_ejecucion=? WHERE id=? AND laboreo_id=?")
        .run(ejecutado ? 1 : 0, ejecutado ? (fecha_ejecucion || hoy) : null, notas_ejecucion || null, req.params.itemId, req.params.id);
    } else {
      // Edición completa
      const total = (parseFloat(cantidad||item.cantidad)||0) * (parseFloat(precio_unitario||item.precio_unitario)||0);
      db.prepare("UPDATE laboreo_items SET descripcion=?,cantidad=?,unidad=?,precio_unitario=?,total=?,categoria=?,ejecutado=?,fecha_ejecucion=?,notas_ejecucion=? WHERE id=? AND laboreo_id=?")
        .run(descripcion||item.descripcion, parseFloat(cantidad||item.cantidad)||0, unidad||item.unidad||'kg', parseFloat(precio_unitario||item.precio_unitario)||0, total, categoria||item.categoria||'INSUMO', ejecutado!==undefined?ejecutado:item.ejecutado, fecha_ejecucion||item.fecha_ejecucion, notas_ejecucion||item.notas_ejecucion, req.params.itemId, req.params.id);
    }
    const result = recalcularTotalLaboreo(req.params.id);
    res.json({ ok: true, ...result });
  });

  app.post("/api/laboreos/:id/items/:itemId/ejecutar", (req, res) => {
    const hoy = new Date().toISOString().slice(0,10);
    const { fecha, notas } = req.body;
    db.prepare("UPDATE laboreo_items SET ejecutado=1, fecha_ejecucion=?, notas_ejecucion=? WHERE id=? AND laboreo_id=?")
      .run(fecha || hoy, notas || null, req.params.itemId, req.params.id);
    const result = recalcularTotalLaboreo(req.params.id);
    res.json({ ok: true, ...result });
  });

  app.post("/api/laboreos/:id/items/:itemId/desejecutar", (req, res) => {
    db.prepare("UPDATE laboreo_items SET ejecutado=0, fecha_ejecucion=NULL, notas_ejecucion=NULL WHERE id=? AND laboreo_id=?")
      .run(req.params.itemId, req.params.id);
    const result = recalcularTotalLaboreo(req.params.id);
    res.json({ ok: true, ...result });
  });

  app.delete("/api/laboreos/:id/items/:itemId", (req, res) => {
    db.prepare("DELETE FROM laboreo_items WHERE id=? AND laboreo_id=?").run(req.params.itemId, req.params.id);
    const tot = db.prepare("SELECT COALESCE(SUM(total),0) as t FROM laboreo_items WHERE laboreo_id=?").get(req.params.id).t;
    db.prepare("UPDATE laboreos SET total_presupuestado=? WHERE id=?").run(tot, req.params.id);
    res.json({ ok: true });
  });

  app.get("/api/stock", (req, res) => {
    res.json(getStockValorizado(req.query.campo));
  });

  app.put("/api/stock/:id", (req, res) => {
    const { nombre, rubro, categoria, unidad, notas } = req.body;
    const p = db.prepare("SELECT * FROM stock_productos WHERE id=?").get(req.params.id);
    if (!p) return res.status(404).json({ error: 'Producto no encontrado' });
    db.prepare("UPDATE stock_productos SET nombre=?,rubro=?,categoria=?,unidad=?,notas=? WHERE id=?")
      .run((nombre||p.nombre).toUpperCase(), (rubro||p.rubro||'AGRICOLA').toUpperCase(), (categoria||p.categoria).toUpperCase(), unidad||p.unidad, notas!==undefined?notas:p.notas, req.params.id);
    res.json({ ok: true });
  });

  app.delete("/api/stock/:id", (req, res) => {
    db.prepare("DELETE FROM stock_movimientos WHERE producto_id=?").run(req.params.id);
    db.prepare("UPDATE orden_items SET producto_id=NULL WHERE producto_id=?").run(req.params.id);
    db.prepare("DELETE FROM stock_productos WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/stock/compra", (req, res) => {
    const r = comprarInsumo(req.body || {});
    if (r.error) return res.status(400).json(r);
    res.json(r);
  });

  app.get("/api/stock/lista", (req, res) => {
    const campo = req.query.campo;
    const rubro = req.query.rubro;
    let q = "SELECT id, nombre, rubro, categoria, unidad, cantidad, campo FROM stock_productos WHERE 1=1";
    const p = [];
    if (campo) { q += " AND campo = ?"; p.push(campo); }
    if (rubro) { q += " AND rubro = ?"; p.push(rubro.toUpperCase()); }
    q += " ORDER BY rubro, nombre";
    res.json(db.prepare(q).all(...p));
  });

  app.post("/api/stock/:id/entrada", (req, res) => {
    const { cantidad, precio_unitario, fecha, notas } = req.body;
    if (!cantidad) return res.status(400).json({ error: 'Falta cantidad' });
    const hoy = new Date().toISOString().slice(0,10);
    const r = entradaStock(req.params.id, cantidad, precio_unitario, fecha||hoy, notas);
    if (!r) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json({ ok: true, ...r });
  });

  app.post("/api/stock/:id/ajuste", (req, res) => {
    const { cantidad_nueva, notas } = req.body;
    const p = db.prepare("SELECT * FROM stock_productos WHERE id=?").get(req.params.id);
    if (!p) return res.status(404).json({ error: 'Producto no encontrado' });
    const nueva = parseFloat(cantidad_nueva) || 0;
    const diff = nueva - (p.cantidad || 0);
    const hoy = new Date().toISOString().slice(0,10);
    db.prepare("UPDATE stock_productos SET cantidad=? WHERE id=?").run(nueva, req.params.id);
    db.prepare("INSERT INTO stock_movimientos (producto_id,fecha,tipo,cantidad,precio_unitario,notas) VALUES (?,?,'AJUSTE',?,?,?)")
      .run(req.params.id, hoy, diff, p.precio_unitario||0, notas||'Ajuste por recuento');
    res.json({ ok: true, cantidad: nueva });
  });

  app.get("/api/stock/:id/movimientos", (req, res) => {
    const movs = db.prepare("SELECT * FROM stock_movimientos WHERE producto_id=? ORDER BY id DESC").all(req.params.id);
    res.json(movs);
  });

  app.get("/api/ordenes", (req, res) => {
    const { anio, lote, estado, campo } = req.query;
    let q = "SELECT o.*, lt.hectareas as lote_hectareas, lt.ha_sembrables as lote_ha_sembrables FROM ordenes_trabajo o LEFT JOIN lotes lt ON lt.nombre = o.lote WHERE 1=1";
    const p = [];
    if (campo) { q += " AND o.campo = ?"; p.push(campo); }
    if (anio) { q += " AND o.anio = ?"; p.push(parseInt(anio)); }
    if (lote) { q += " AND LOWER(o.lote) LIKE ?"; p.push('%'+lote.toLowerCase()+'%'); }
    if (estado) { q += " AND o.estado = ?"; p.push(estado); }
    q += " ORDER BY o.anio DESC, o.numero DESC";
    const ordenes = db.prepare(q).all(...p);
    const withItems = ordenes.map(o => ({
      ...o,
      numero_display: `${o.numero}/${o.anio}`,
      items: db.prepare(`
        SELECT oi.*, sp.nombre as producto_nombre, sp.cantidad as stock_actual
        FROM orden_items oi LEFT JOIN stock_productos sp ON sp.id = oi.producto_id
        WHERE oi.orden_id = ? ORDER BY oi.tipo, oi.id
      `).all(o.id)
    }));
    res.json(withItems);
  });

  app.get("/api/ordenes/:id", (req, res) => {
    const det = getOrdenDetalle(req.params.id);
    if (!det) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json(det);
  });

  app.delete("/api/ordenes/:id", (req, res) => {
    db.prepare("DELETE FROM orden_items WHERE orden_id=?").run(req.params.id);
    db.prepare("DELETE FROM orden_cambios WHERE orden_id=?").run(req.params.id);
    db.prepare("DELETE FROM ordenes_trabajo WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/ordenes/:id/cambios", (req, res) => {
    const { texto } = req.body;
    if (!texto) return res.status(400).json({ error: 'Falta texto' });
    logCambioOrden(req.params.id, texto);
    res.json({ ok: true });
  });

  app.post("/api/ordenes/:id/items", (req, res) => {
    const { tipo, etapa, producto_id, descripcion, cantidad, unidad, precio_unitario, dosis } = req.body;
    const o = db.prepare("SELECT * FROM ordenes_trabajo WHERE id=?").get(req.params.id);
    if (!o) return res.status(404).json({ error: 'Orden no encontrada' });
    const tipoFinal = (tipo || 'INSUMO').toUpperCase();

    // Si es INSUMO con producto vinculado, tomo unidad y precio del stock por defecto
    let desc = descripcion, uni = unidad, precio = parseFloat(precio_unitario) || 0, prodId = producto_id || null;
    if (tipoFinal === 'INSUMO' && prodId) {
      const prod = db.prepare("SELECT * FROM stock_productos WHERE id=?").get(prodId);
      if (prod) {
        if (!desc) desc = prod.nombre;
        if (!uni) uni = prod.unidad;
        if (!precio) precio = prod.precio_unitario || 0;
      }
    }
    if (!desc) return res.status(400).json({ error: 'Falta descripcion o producto' });
    // Cantidad: si viene dosis>0 y la orden tiene ha, cantidad = dosis × ha; si no, la cantidad directa
    const dos = parseFloat(dosis) || 0;
    const ha = parseFloat(o.hectareas) || 0;
    let cant = parseFloat(cantidad) || 0;
    if (dos > 0 && ha > 0) cant = dos * ha;
    const total = cant * precio;
    const etapaFinal = (etapa || 'GENERAL').toUpperCase().trim() || 'GENERAL';
    const r = db.prepare("INSERT INTO orden_items (orden_id,tipo,etapa,producto_id,descripcion,dosis,cantidad,unidad,precio_unitario,total) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(req.params.id, tipoFinal, etapaFinal, tipoFinal==='INSUMO'?prodId:null, desc, dos, cant, uni||'kg', precio, total);
    const result = recalcularOrden(req.params.id);
    res.json({ id: r.lastInsertRowid, total, cantidad: cant, ...result });
  });

  app.put("/api/ordenes/:id/items/:itemId", (req, res) => {
    const item = db.prepare("SELECT * FROM orden_items WHERE id=? AND orden_id=?").get(req.params.itemId, req.params.id);
    if (!item) return res.status(404).json({ error: 'Item no encontrado' });
    const { tipo, etapa, producto_id, descripcion, cantidad, unidad, precio_unitario, dosis } = req.body;

    const nuevaDesc = descripcion !== undefined ? descripcion : item.descripcion;
    const nuevoPrecio = precio_unitario !== undefined ? (parseFloat(precio_unitario)||0) : item.precio_unitario;
    const nuevaUni = unidad !== undefined ? unidad : item.unidad;
    const nuevoTipo = tipo !== undefined ? tipo.toUpperCase() : item.tipo;
    const nuevoProd = producto_id !== undefined ? (producto_id||null) : item.producto_id;
    const nuevaEtapa = etapa !== undefined ? ((etapa||'GENERAL').toUpperCase().trim() || 'GENERAL') : (item.etapa || 'GENERAL');
    const nuevaDosis = dosis !== undefined ? (parseFloat(dosis)||0) : (item.dosis||0);

    // Cantidad: si hay dosis>0 y la orden tiene ha, recalculo; si no, uso la cantidad provista/actual
    const ord = db.prepare("SELECT hectareas FROM ordenes_trabajo WHERE id=?").get(req.params.id);
    const ha = parseFloat(ord?.hectareas) || 0;
    let nuevaCant = cantidad !== undefined ? (parseFloat(cantidad)||0) : item.cantidad;
    if (nuevaDosis > 0 && ha > 0) nuevaCant = nuevaDosis * ha;
    const total = nuevaCant * nuevoPrecio;

    // Bitácora: registrar el cambio de descripción/producto si cambió
    if (descripcion !== undefined && descripcion !== item.descripcion) {
      logCambioOrden(req.params.id, `Se cambió "${item.descripcion}" por "${descripcion}"`);
    }

    db.prepare("UPDATE orden_items SET tipo=?,etapa=?,producto_id=?,descripcion=?,dosis=?,cantidad=?,unidad=?,precio_unitario=?,total=? WHERE id=?")
      .run(nuevoTipo, nuevaEtapa, nuevoTipo==='INSUMO'?nuevoProd:null, nuevaDesc, nuevaDosis, nuevaCant, nuevaUni, nuevoPrecio, total, req.params.itemId);
    const result = recalcularOrden(req.params.id);
    res.json({ ok: true, total, ...result });
  });

  app.delete("/api/ordenes/:id/items/:itemId", (req, res) => {
    const item = db.prepare("SELECT * FROM orden_items WHERE id=? AND orden_id=?").get(req.params.itemId, req.params.id);
    if (!item) return res.status(404).json({ error: 'Item no encontrado' });
    // Si estaba ejecutado y descontó stock, revertir la salida
    if (item.ejecutado && item.producto_id && item.cantidad_ejecutada > 0) {
      const hoy = new Date().toISOString().slice(0,10);
      entradaStock(item.producto_id, item.cantidad_ejecutada, 0, hoy, `Reversión por borrado item orden #${req.params.id}`);
    }
    db.prepare("DELETE FROM orden_items WHERE id=? AND orden_id=?").run(req.params.itemId, req.params.id);
    const result = recalcularOrden(req.params.id);
    res.json({ ok: true, ...result });
  });

  app.post("/api/ordenes/:id/items/:itemId/ejecutar", (req, res) => {
    const item = db.prepare("SELECT * FROM orden_items WHERE id=? AND orden_id=?").get(req.params.itemId, req.params.id);
    if (!item) return res.status(404).json({ error: 'Item no encontrado' });
    if (item.ejecutado) return res.status(400).json({ error: 'El item ya está ejecutado' });
    const hoy = new Date().toISOString().slice(0,10);
    const { cantidad_ejecutada, fecha, notas } = req.body;
    // Cantidad real usada — por defecto la planificada
    const cantEjec = cantidad_ejecutada !== undefined && cantidad_ejecutada !== null && cantidad_ejecutada !== ''
      ? (parseFloat(cantidad_ejecutada)||0) : item.cantidad;
    const totalEjec = cantEjec * item.precio_unitario;

    db.prepare("UPDATE orden_items SET ejecutado=1, cantidad_ejecutada=?, total_ejecutado=?, fecha_ejecucion=?, notas=? WHERE id=?")
      .run(cantEjec, totalEjec, fecha||hoy, notas!==undefined?notas:item.notas, req.params.itemId);

    // Descontar del stock si es INSUMO vinculado a un producto
    let stockInfo = null;
    if (item.tipo === 'INSUMO' && item.producto_id && cantEjec > 0) {
      stockInfo = salidaStock(item.producto_id, cantEjec, fecha||hoy, `Consumo orden #${req.params.id} — ${item.descripcion}`, req.params.id);
    }
    // Bitácora si la cantidad ejecutada difiere de la planificada
    if (cantEjec !== item.cantidad) {
      logCambioOrden(req.params.id, `Ejecutado "${item.descripcion}": ${cantEjec} ${item.unidad} (planificado ${item.cantidad})`);
    }
    const result = recalcularOrden(req.params.id);
    res.json({ ok: true, stock: stockInfo, ...result });
  });

  app.post("/api/ordenes/:id/items/:itemId/desejecutar", (req, res) => {
    const item = db.prepare("SELECT * FROM orden_items WHERE id=? AND orden_id=?").get(req.params.itemId, req.params.id);
    if (!item) return res.status(404).json({ error: 'Item no encontrado' });
    if (!item.ejecutado) return res.status(400).json({ error: 'El item no está ejecutado' });
    const hoy = new Date().toISOString().slice(0,10);
    // Reponer stock si había descontado
    if (item.tipo === 'INSUMO' && item.producto_id && item.cantidad_ejecutada > 0) {
      entradaStock(item.producto_id, item.cantidad_ejecutada, 0, hoy, `Reversión ejecución orden #${req.params.id} — ${item.descripcion}`, req.params.id);
    }
    db.prepare("UPDATE orden_items SET ejecutado=0, cantidad_ejecutada=0, total_ejecutado=0, fecha_ejecucion=NULL WHERE id=?").run(req.params.itemId);
    const result = recalcularOrden(req.params.id);
    res.json({ ok: true, ...result });
  });

};
