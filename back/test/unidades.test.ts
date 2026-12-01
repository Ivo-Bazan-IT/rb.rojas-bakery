/* Recetas base por unidades y presupuestos con varios productos. Uso: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ContextoCostos, RecetaCosto } from '../src/domain/costos.ts';
import { CalculadoraBudin, CalculadoraMesaDulce, CalculadoraTorta, sumarCalculos, type ProductoCalculable } from '../src/domain/calculadoras.ts';
import { DomainError } from '../src/domain/errores.ts';
import { conListaProductos } from '../src/modules/cotizador.ts';

const $ = (pesos: number) => Math.round(pesos * 100);
const cerca = (real: number, esperadoPesos: number) => assert.ok(Math.abs(real - $(esperadoPesos)) < 1, `${real / 100} ≠ ${esperadoPesos}`);
const ctx = () => new ContextoCostos({
  margenPct: 30, redondeoTorta: $(100), redondeoMesaDulce: $(100), valorHora: $(3600), horasLaborales: 160,
  servicios: [], gastosExclusivos: 0, amortizacion: 0, senaPct: 50,
});
const producto = (p: Partial<ProductoCalculable>): ProductoCalculable => ({
  nombre: 'Prueba', tipo: 'torta', armadoMin: 0, decoracionMinUnidad: 0, porcionesMin: null, porcionesMax: null, recetas: [], ...p,
});
// Receta que rinde 36 unidades y cuesta $7.200: $200 la unidad, $2.400 la docena.
const macarons = () => new RecetaCosto({ nombre: 'Macarons', escala: 'volumen', trabajoMin: 72, hornoMin: 36, rendimiento: 36, costo: $(7200) });

test('receta base: costo total, por unidad y por docena según lo que rinde', () => {
  const r = macarons();
  cerca(r.costo, 7200);
  cerca(r.costoUnidad!, 200);
  cerca(r.costoDocena!, 2400);
  cerca(r.costoDeUnidades(6), 1200);
  const sinRinde = new RecetaCosto({ nombre: 'Bizcochuelo', escala: 'volumen', trabajoMin: 0, hornoMin: 0, costo: $(5000) });
  assert.equal(sinRinde.costoUnidad, null);
  assert.equal(sinRinde.costoDocena, null);
  assert.throws(() => sinRinde.costoDeUnidades(2), DomainError);
});

test('producto: sin unidades usa la receta completa; con unidades, la parte proporcional (costo y tiempo)', () => {
  const calc = new CalculadoraBudin(ctx());
  const completa = calc.calcular(producto({ tipo: 'budin', recetas: [{ receta: macarons(), rol: 'base', cantidad: 1 }] }));
  cerca(completa.ingredientes, 7200);
  assert.equal(completa.trabajoMin, 72);
  const seis = calc.calcular(producto({ tipo: 'budin', recetas: [{ receta: macarons(), rol: 'base', cantidad: 1, unidades: 6 }] }));
  cerca(seis.ingredientes, 1200); // 6 × $200
  assert.equal(seis.trabajoMin, 12); // 72 min ÷ 36 × 6
  assert.equal(seis.hornoMin, 6);
  assert.equal(seis.recetas[0]!.unidades, 6);
});

test('torta: una receta por unidades no escala con el tamaño ni deja la torta en tamaño único', () => {
  const calc = new CalculadoraTorta(ctx());
  const bizcocho = new RecetaCosto({ nombre: 'Bizcocho', escala: 'volumen', trabajoMin: 0, hornoMin: 0, costo: $(10000) });
  const p = producto({ recetas: [{ receta: bizcocho, rol: 'base', cantidad: 1 }, { receta: macarons(), rol: 'base', cantidad: 1, unidades: 12 }] });
  const r22 = calc.calcular(p, { tamano: 22 });
  cerca(r22.ingredientes, 10000 * 1.21 + 2400);
  assert.equal(r22.tamano, 22);
});

test('mesa dulce: con unidades, usa esas unidades de la receta por cada unidad pedida', () => {
  const calc = new CalculadoraMesaDulce(ctx());
  // 2 macarons por unidad × 24 unidades = 48 macarons = 1,33 recetas y 2 tandas.
  const r = calc.calcular(producto({ tipo: 'mesa_dulce', recetas: [{ receta: macarons(), rol: 'base', cantidad: 1, unidades: 2 }] }), { cantidad: 24 });
  cerca(r.ingredientes, 9600);
  assert.equal(r.tandas, 2);
  assert.equal(r.trabajoMin, 72 * 2);
});

test('mesa dulce: un producto que ya trae 4 unidades, presupuestado × 1, cuesta 4 unidades (no 16)', () => {
  const caja = producto({ tipo: 'mesa_dulce', recetas: [{ receta: macarons(), rol: 'base', cantidad: 1, unidades: 4 }] });
  const r = new CalculadoraMesaDulce(ctx()).calcular(caja, { cantidad: 1 });
  cerca(r.ingredientes, 800); // 4 × $200
  assert.equal(r.unidades, 1);
});

test('por unidades sin rendimiento cargado da error', () => {
  const sinRinde = new RecetaCosto({ nombre: 'Relleno', escala: 'volumen', trabajoMin: 0, hornoMin: 0, costo: $(1000) });
  assert.throws(() => new CalculadoraBudin(ctx()).calcular(producto({ tipo: 'budin', recetas: [{ receta: sinRinde, rol: 'base', cantidad: 1, unidades: 3 }] })), DomainError);
});

test('varios productos: se suman costos, precios, tiempos e insumos; la porción solo con un producto', () => {
  const c = ctx();
  const a = new CalculadoraBudin(c).calcular(producto({ tipo: 'budin', porcionesMin: 10, recetas: [{ receta: macarons(), rol: 'base', cantidad: 1 }] }));
  const b = new CalculadoraMesaDulce(c).calcular(producto({ tipo: 'mesa_dulce', recetas: [{ receta: macarons(), rol: 'base', cantidad: 1 }] }), { cantidad: 12 });
  const t = sumarCalculos([a, b]);
  assert.equal(t.precio, a.precio + b.precio);
  cerca(t.costoTotal, (a.costoTotal + b.costoTotal) / 100);
  assert.equal(t.trabajoMin, a.trabajoMin + b.trabajoMin);
  assert.equal(t.porPorcion, null);
  assert.equal(sumarCalculos([a]).porPorcion, a.porPorcion);
});

test('el formato viejo de un solo producto se convierte en una lista', () => {
  assert.deepEqual(conListaProductos({ productoId: 3, tamano: 22, extras: [] }),
    { extras: [], productos: [{ productoId: 3, tamano: 22, forrado: undefined, cantidad: undefined, insumos: undefined, ajusteTrabajoMin: undefined, ajusteHornoMin: undefined }] });
  assert.deepEqual(conListaProductos({ productoId: null }), { productos: [] });
  assert.deepEqual(conListaProductos({ productos: [] }), { productos: [] });
});
