/* Cotizador: arma el contexto de costos del mes desde la base y calcula cualquier producto.
   Es el puente entre la base de datos y el dominio puro (domain/). */
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { Db } from '../core/db.ts';
import { Controlador } from '../core/Controlador.ts';
import { DatosInvalidos, NoEncontrado } from '../core/errores.ts';
import { idRef } from '../core/esquemas.ts';
import { ContextoCostos, amortizacionMensual } from '../domain/costos.ts';
import {
  Cotizacion, calculadoraPara, sumarCalculos, type CalculoTotal, type OpcionesCalculo, type ProductoCalculable, type ResultadoCalculo,
} from '../domain/calculadoras.ts';
import { DomainError } from '../domain/errores.ts';
import { FORRADOS, TAMANO_MAX, TAMANO_MIN, TAMANO_REFERENCIA, type Forrado, type HorasGasto, type RolReceta, type TipoProducto } from '../domain/valores.ts';
import { recetaDominio } from './recetas.ts';
import { insumoDominio } from './insumos.ts';

export const incluirProductoCalculo = {
  recetas: { include: { receta: { include: { ingredientes: { include: { insumo: true } } } } }, orderBy: { id: 'asc' } },
  insumos: { include: { insumo: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.ProductoInclude;
export type ProductoConRecetas = Prisma.ProductoGetPayload<{ include: typeof incluirProductoCalculo }>;

/** Diámetro de una torta en cm. */
export const tamanoTorta = z.number().int('tiene que ser un número entero de cm')
  .min(TAMANO_MIN, `tiene que ser de ${TAMANO_MIN} cm o más`).max(TAMANO_MAX, `tiene que ser de ${TAMANO_MAX} cm o menos`);
/** Ingrediente suelto (producto o presupuesto): insumo + cantidad en g, ml o u. */
export const insumoSuelto = z.object({ insumoId: idRef, cantidad: z.number().positive('tiene que ser mayor que 0') });
/** ± minutos para un pedido puntual. */
export const ajusteMin = z.number().int().min(-24 * 60).max(24 * 60 * 7);

/** No se repite un insumo en la misma lista: se suman las cantidades en una fila. */
export function sinRepetidos(lista: { insumoId: number }[]) {
  if (new Set(lista.map((i) => i.insumoId)).size !== lista.length) throw new DatosInvalidos('Hay un ingrediente repetido. Sumá las cantidades en una sola fila.');
}

/** Extra elegido con su cantidad. Acepta el formato viejo (solo el id = 1 unidad); los repetidos se suman. */
export const extrasElegidos = z.array(z.union([
  idRef.transform((id) => ({ id, cantidad: 1 })),
  z.object({ id: idRef, cantidad: z.number().int('tiene que ser un número entero').min(1, 'tiene que ser 1 o más').max(999, 'tiene que ser 999 o menos') }),
])).default([]).transform((l) => {
  const m = new Map<number, number>();
  for (const e of l) m.set(e.id, (m.get(e.id) ?? 0) + e.cantidad);
  return [...m].map(([id, cantidad]) => ({ id, cantidad }));
});
/** Línea de extra cotizada: precio = precioUnitario × cantidad. */
export interface ExtraCotizado { id: number; nombre: string; cantidad: number; precioUnitario: number; precio: number }

/** Un producto del presupuesto con sus opciones: tamaño, forrado, unidades, ingredientes extra y ajustes de tiempo. */
export const itemPresupuesto = z.object({
  productoId: idRef,
  tamano: tamanoTorta.nullable().optional(),
  forrado: z.enum(FORRADOS).nullable().optional(),
  cantidad: z.number().int().nullable().optional(),
  insumos: z.array(insumoSuelto).default([]),
  ajusteTrabajoMin: ajusteMin.default(0),
  ajusteHornoMin: ajusteMin.default(0),
});
export type ItemPresupuesto = z.infer<typeof itemPresupuesto>;
export const MAX_PRODUCTOS = 30;
export const listaProductos = z.array(itemPresupuesto).max(MAX_PRODUCTOS, `hasta ${MAX_PRODUCTOS} productos por presupuesto`);

/** Acepta el formato viejo de un solo producto (productoId, tamano… en la raíz) y lo pasa a `productos: [...]`. */
export function conListaProductos(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  if ('productos' in b || !('productoId' in b)) return b;
  const { productoId, tamano, forrado, cantidad, insumos, ajusteTrabajoMin, ajusteHornoMin, ...resto } = b;
  return { ...resto, productos: productoId == null ? [] : [{ productoId, tamano, forrado, cantidad, insumos, ajusteTrabajoMin, ajusteHornoMin }] };
}

export const esquemaOpciones = z.preprocess(conListaProductos, z.object({
  productos: listaProductos.min(1, 'elegí al menos un producto'),
  extras: extrasElegidos,
  zonaEnvioId: idRef.nullable().optional(),
}));
export type OpcionesCotizacion = z.infer<typeof esquemaOpciones>;

/** Cómo se llama el producto en el presupuesto y en el PDF: "Torta Rogel · 22 cm", "Alfajores × 24". */
export function descripcionItem(nombre: string, c: ResultadoCalculo) {
  if (c.tipo === 'torta') return c.tamano ? `${nombre} · ${c.tamano} cm` : nombre;
  if (c.tipo === 'mesa_dulce') return c.unidades === 1 ? nombre : `${nombre} × ${c.unidades}`;
  return nombre;
}

export interface ProductoCotizado {
  producto: { id: number; nombre: string; tipo: TipoProducto };
  descripcion: string;
  /** Opciones efectivas (las que no aplican al tipo quedan en null). */
  tamano: number | null; forrado: Forrado | null; cantidad: number | null;
  calculo: ResultadoCalculo;
}

export interface ResultadoCotizacion {
  productos: ProductoCotizado[];
  /** Suma de todos los productos. */
  calculo: CalculoTotal;
  extras: ExtraCotizado[];
  envio: { id: number; nombre: string; precio: number; esRetiro: boolean } | null;
  total: number; senaPct: number; sena: number; saldo: number;
  contexto: { margenPct: number; valorHora: number | null; horasLaborales: number | null; serviciosPorHoraTrabajo: number; serviciosPorHoraHorno: number; gastosPorHora: number };
}

export class Cotizador {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  /** Configuración + servicios compartidos + gastos exclusivos + amortización de equipos. */
  async contexto(): Promise<ContextoCostos> {
    const [cfg, gastos, equipos] = await Promise.all([
      this.db.configuracion.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } }),
      this.db.gastoFijo.findMany({ where: { activo: true } }),
      this.db.equipo.findMany({ where: { activo: true } }),
    ]);
    return new ContextoCostos({
      margenPct: cfg.margenPct, redondeoTorta: cfg.redondeoTorta, redondeoMesaDulce: cfg.redondeoMesaDulce,
      valorHora: cfg.valorHora, horasLaborales: cfg.horasLaborales, horasMesServicios: cfg.horasMesServicios, senaPct: cfg.senaPct,
      servicios: gastos.filter((g) => g.tipo === 'compartido').map((g) => ({ nombre: g.nombre, factura: g.monto, factor: g.factor, usaHoras: g.usaHoras as HorasGasto })),
      gastosExclusivos: gastos.filter((g) => g.tipo === 'exclusivo').reduce((s, g) => s + g.monto, 0),
      amortizacion: Math.round(equipos.reduce((s, e) => s + amortizacionMensual(e.valor, e.vidaUtilAnios), 0)),
    });
  }

  static aCalculable(p: ProductoConRecetas): ProductoCalculable {
    return {
      nombre: p.nombre, tipo: p.tipo as TipoProducto, armadoMin: p.armadoMin, decoracionMinUnidad: p.decoracionMinUnidad,
      porcionesMin: p.porcionesMin, porcionesMax: p.porcionesMax,
      recetas: p.recetas.map((r) => ({ receta: recetaDominio(r.receta), rol: r.rol as RolReceta, cantidad: r.cantidad, unidades: r.unidades })),
      insumos: p.insumos.map((i) => ({ insumo: insumoDominio(i.insumo), cantidad: i.cantidad })),
    };
  }

  calcularProducto(p: ProductoConRecetas, o: OpcionesCalculo, ctx: ContextoCostos): ResultadoCalculo {
    try {
      return calculadoraPara(p.tipo as TipoProducto, ctx).calcular(Cotizador.aCalculable(p), o);
    } catch (e) {
      if (e instanceof DomainError) throw new DatosInvalidos(e.message);
      throw e;
    }
  }

  /** Precios del catálogo para mostrar (tortas: 20 cm de referencia, o su tamaño único; mesa dulce: 1 producto). */
  preciosCatalogo(p: ProductoConRecetas, ctx: ContextoCostos) {
    const tipo = p.tipo as TipoProducto;
    if (tipo === 'torta') {
      const forrados = FORRADOS.filter((f) => p.recetas.some((r) => r.rol === `forrado_${f}`));
      const opciones = forrados.length ? forrados : [undefined];
      return opciones.map((forrado) => {
        const c = this.calcularProducto(p, { tamano: TAMANO_REFERENCIA, forrado }, ctx);
        return { tamano: c.tamano, forrado: forrado ?? null, ...this.resumen(c) };
      });
    }
    if (tipo === 'mesa_dulce') return [{ cantidad: 1, ...this.resumen(this.calcularProducto(p, { cantidad: 1 }, ctx)) }];
    return [this.resumen(this.calcularProducto(p, {}, ctx))];
  }

  private resumen(c: ResultadoCalculo) {
    return { precio: c.precio, porPorcion: c.porPorcion, porciones: c.porciones, costoTotal: c.costoTotal, trabajoMin: c.trabajoMin, hornoMin: c.hornoMin, avisos: c.avisos };
  }

  async productoConRecetas(id: number) {
    const p = await this.db.producto.findUnique({ where: { id }, include: incluirProductoCalculo });
    if (!p) throw new NoEncontrado('El producto');
    return p;
  }

  /** Cotización completa: productos + extras + envío, con seña y saldo. */
  async cotizar(o: OpcionesCotizacion): Promise<ResultadoCotizacion> {
    if (!o.productos.length) throw new DatosInvalidos('Elegí al menos un producto.');
    for (const it of o.productos) sinRepetidos(it.insumos);
    const idsProductos = [...new Set(o.productos.map((it) => it.productoId))];
    const idsInsumos = [...new Set(o.productos.flatMap((it) => it.insumos.map((i) => i.insumoId)))];
    const [productos, ctx, extras, envio, insumos] = await Promise.all([
      this.db.producto.findMany({ where: { id: { in: idsProductos } }, include: incluirProductoCalculo }),
      this.contexto(),
      o.extras.length ? this.db.extra.findMany({ where: { id: { in: o.extras.map((e) => e.id) } } }) : Promise.resolve([]),
      o.zonaEnvioId ? this.db.zonaEnvio.findUnique({ where: { id: o.zonaEnvioId } }) : Promise.resolve(null),
      idsInsumos.length ? this.db.insumo.findMany({ where: { id: { in: idsInsumos } } }) : Promise.resolve([]),
    ]);
    // Un extra borrado del tarifario se ignora (como antes), para no trabar borradores viejos.
    const lineasExtras: ExtraCotizado[] = o.extras.flatMap((x) => {
      const e = extras.find((y) => y.id === x.id);
      return e ? [{ id: e.id, nombre: e.nombre, cantidad: x.cantidad, precioUnitario: e.precio, precio: e.precio * x.cantidad }] : [];
    });
    if (o.zonaEnvioId && !envio) throw new NoEncontrado('La zona de envío');
    if (envio && envio.precio == null && !envio.esRetiro) throw new DatosInvalidos(`Falta cargar el precio del envío a ${envio.nombre} en Costos y ajustes → Tarifarios.`);

    const cotizados: ProductoCotizado[] = o.productos.map((it) => {
      const p = productos.find((x) => x.id === it.productoId);
      if (!p) throw new NoEncontrado('Uno de los productos');
      const insumosExtra = it.insumos.map((i) => {
        const ins = insumos.find((x) => x.id === i.insumoId);
        if (!ins) throw new NoEncontrado('Uno de los ingredientes');
        return { insumo: insumoDominio(ins), cantidad: i.cantidad };
      });
      const calculo = this.calcularProducto(p, {
        tamano: it.tamano ?? undefined, forrado: it.forrado ?? undefined, cantidad: it.cantidad ?? undefined, insumosExtra,
        ajusteTrabajoMin: it.ajusteTrabajoMin, ajusteHornoMin: it.ajusteHornoMin,
      }, ctx);
      const tipo = p.tipo as TipoProducto;
      return {
        producto: { id: p.id, nombre: p.nombre, tipo }, descripcion: descripcionItem(p.nombre, calculo),
        tamano: tipo === 'torta' ? calculo.tamano : null, forrado: tipo === 'torta' ? (it.forrado ?? null) : null,
        cantidad: tipo === 'mesa_dulce' ? calculo.unidades : null, calculo,
      };
    });
    const calculo = sumarCalculos(cotizados.map((c) => c.calculo));
    const env = envio ? { id: envio.id, nombre: envio.nombre, precio: envio.precio ?? 0, esRetiro: envio.esRetiro } : null;
    const cot = new Cotizacion({ precioProducto: calculo.precio, extras: lineasExtras, envio: env, senaPct: ctx.senaPct });
    return {
      productos: cotizados, calculo, extras: lineasExtras, envio: env,
      total: cot.total, senaPct: ctx.senaPct, sena: cot.sena, saldo: cot.saldo,
      contexto: {
        margenPct: ctx.margenPct, valorHora: ctx.valorHora, horasLaborales: ctx.horasLaborales,
        serviciosPorHoraTrabajo: ctx.serviciosPorHoraTrabajo, serviciosPorHoraHorno: ctx.serviciosPorHoraHorno, gastosPorHora: ctx.gastosPorHora,
      },
    };
  }
}

export class ControladorCotizador extends Controlador {
  readonly ruta = '/cotizador';
  constructor(cotizador: Cotizador) {
    super();
    this.router.post('/calcular', this.h(async (req) => {
      const r = esquemaOpciones.safeParse(req.body);
      if (!r.success) throw new DatosInvalidos('Elegí al menos un producto para calcular.', r.error.issues);
      return cotizador.cotizar(r.data);
    }));
    this.router.get('/contexto', this.h(async () => {
      const c = await cotizador.contexto();
      return {
        serviciosPorHoraTrabajo: c.serviciosPorHoraTrabajo, serviciosPorHoraHorno: c.serviciosPorHoraHorno,
        gastosPorHora: c.gastosPorHora, amortizacion: c.amortizacion, gastosExclusivos: c.gastosExclusivos, avisos: c.avisos,
      };
    }));
  }
}
