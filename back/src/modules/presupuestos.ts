/* Presupuestos: borrador → enviado (snapshot de precios, PDF) → convertido en pedido.
   Un presupuesto lleva uno o más productos, cada uno con sus opciones (tamaño, forrado, unidades,
   ingredientes extra y ajustes de tiempo), más extras y envío para todo el pedido.
   Se pueden editar en cualquier estado: los precios quedan como estaban salvo que cambie algo que los afecte
   (productos y sus opciones, extras o envío); ahí se recalculan con los costos actuales.
   Un enviado se puede cancelar (el cliente no siguió) y reactivar; también se puede eliminar si no es pedido. */
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { Db } from '../core/db.ts';
import { Controlador } from '../core/Controlador.ts';
import { Conflicto, DatosInvalidos, NoEncontrado } from '../core/errores.ts';
import { idRef, texto } from '../core/esquemas.ts';
import { conListaProductos, extrasElegidos, listaProductos, type Cotizador, type ItemPresupuesto } from './cotizador.ts';
import { insumoDominio } from './insumos.ts';

/** Fecha sin hora "AAAA-MM-DD". Se guarda a las 12:00 UTC para que no cambie de día por la zona horaria. */
export const fechaDia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'usá el formato AAAA-MM-DD').transform((s) => new Date(`${s}T12:00:00Z`));
export const diaISO = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

const campos = z.object({
  clienteNombre: texto(120).default(''),
  clienteTelefono: texto(40).default(''),
  direccion: texto(200).default(''),
  fechaEntrega: fechaDia.nullable().optional(),
  horaEntrega: z.string().regex(/^(\d{2}:\d{2})?$/, 'usá el formato HH:MM').default(''),
  productos: listaProductos.default([]),
  detalle: texto(2000).default(''),
  fotoReferenciaUrl: z.string().nullable().optional(),
  extras: extrasElegidos,
  zonaEnvioId: idRef.nullable().optional(),
});
// El formato viejo (un solo producto en la raíz) se sigue aceptando.
const esquema = z.preprocess(conListaProductos, campos);
const esquemaParcial = z.preprocess(conListaProductos, campos.partial());
type Datos = z.infer<typeof campos>;

const incluir = {
  lineas: { orderBy: { orden: 'asc' } },
  pedido: true,
  productos: { orderBy: { orden: 'asc' }, include: { insumos: { include: { insumo: true }, orderBy: { id: 'asc' } } } },
} satisfies Prisma.PresupuestoInclude;
type PresupuestoCompleto = Prisma.PresupuestoGetPayload<{ include: typeof incluir }>;

/** Extras guardados en el cálculo congelado. Los presupuestos viejos no tienen cantidad: valen 1. */
const extrasGuardados = (calculo: string): { id: number; cantidad: number }[] =>
  (JSON.parse(calculo || '{}').extras ?? []).map((e: { id: number; cantidad?: number }) => ({ id: e.id, cantidad: e.cantidad ?? 1 }));

/** Productos guardados, en el formato con el que se cotizan. */
const productosGuardados = (p: PresupuestoCompleto): ItemPresupuesto[] => p.productos
  .filter((it) => it.productoId != null)
  .map((it) => ({
    productoId: it.productoId!, tamano: it.tamano, forrado: it.forrado as ItemPresupuesto['forrado'], cantidad: it.cantidad,
    insumos: it.insumos.map((i) => ({ insumoId: i.insumoId, cantidad: i.cantidad })),
    ajusteTrabajoMin: it.ajusteTrabajoMin, ajusteHornoMin: it.ajusteHornoMin,
  }));

/** Lo que define el precio. Si nada de esto cambia, un presupuesto enviado conserva sus montos. */
const huellaPrecio = (d: Partial<Datos>) => JSON.stringify([
  (d.productos ?? []).map((it) => [
    it.productoId, it.tamano ?? null, it.forrado ?? null, it.cantidad ?? null,
    [...(it.insumos ?? [])].sort((a, b) => a.insumoId - b.insumoId).map((i) => [i.insumoId, i.cantidad]),
    it.ajusteTrabajoMin ?? 0, it.ajusteHornoMin ?? 0,
  ]),
  d.zonaEnvioId ?? null,
  [...(d.extras ?? [])].sort((a, b) => a.id - b.id).map((e) => [e.id, e.cantidad]),
]);

export const numeroLabel = (n: number) => String(n).padStart(4, '0');

type Linea = { tipo: string; descripcion: string; precio: number; orden: number };
type FilaProducto = Omit<Prisma.PresupuestoProductoUncheckedCreateInput, 'id' | 'presupuestoId' | 'insumos' | 'orden'> & { insumos: { insumoId: number; cantidad: number }[] };

export class ServicioPresupuestos {
  private readonly db: Db;
  private readonly cotizador: Cotizador;
  constructor(db: Db, cotizador: Cotizador) { this.db = db; this.cotizador = cotizador; }

  private validar(body: unknown, parcial = false): Partial<Datos> {
    const r = (parcial ? esquemaParcial : esquema).safeParse(body);
    if (!r.success) {
      const i = r.error.issues[0];
      throw new DatosInvalidos(`Revisá el campo «${i?.path.join('.')}»: ${i?.message}.`, r.error.issues);
    }
    return r.data;
  }

  /** Recalcula y arma los campos del snapshot (montos, líneas, productos y costos internos). */
  private async snapshot(d: Partial<Datos>) {
    const base = {
      clienteNombre: d.clienteNombre, clienteTelefono: d.clienteTelefono, direccion: d.direccion,
      fechaEntrega: d.fechaEntrega ?? null, horaEntrega: d.horaEntrega, detalle: d.detalle, fotoReferenciaUrl: d.fotoReferenciaUrl ?? null,
      zonaEnvioId: d.zonaEnvioId ?? null,
    };
    const items = d.productos ?? [];
    if (!items.length) {
      return {
        campos: {
          ...base, productoId: null, productoNombre: '', tipoProducto: null, tamano: null, forrado: null, cantidad: null,
          ajusteTrabajoMin: 0, ajusteHornoMin: 0, precioProducto: 0, total: 0, sena: 0, saldo: 0, senaPct: 0,
          porPorcion: null, porcionesMin: null, porcionesMax: null, calculo: '{}',
        },
        lineas: [] as Linea[], filas: [] as FilaProducto[],
      };
    }
    const c = await this.cotizador.cotizar({ productos: items, extras: d.extras ?? [], zonaEnvioId: d.zonaEnvioId ?? null });
    const filas: FilaProducto[] = c.productos.map((p, i) => ({
      productoId: p.producto.id, productoNombre: p.producto.nombre, tipoProducto: p.producto.tipo,
      tamano: p.tamano, forrado: p.forrado, cantidad: p.cantidad,
      ajusteTrabajoMin: items[i]!.ajusteTrabajoMin ?? 0, ajusteHornoMin: items[i]!.ajusteHornoMin ?? 0,
      precio: p.calculo.precio, porPorcion: p.calculo.porPorcion != null ? Math.round(p.calculo.porPorcion) : null,
      porcionesMin: p.calculo.porciones?.[0] ?? null, porcionesMax: p.calculo.porciones?.[1] ?? null,
      insumos: (items[i]!.insumos ?? []).map((x) => ({ insumoId: x.insumoId, cantidad: x.cantidad })),
    }));
    const lineas: Linea[] = [
      ...c.productos.map((p, i) => ({ tipo: 'producto', descripcion: p.descripcion, precio: p.calculo.precio, orden: i })),
      ...c.extras.map((e, i) => ({ tipo: 'extra', descripcion: e.cantidad > 1 ? `${e.nombre} × ${e.cantidad}` : e.nombre, precio: e.precio, orden: 100 + i })),
      ...(c.envio ? [{ tipo: 'envio', descripcion: c.envio.esRetiro ? 'Retira el cliente' : `Envío · ${c.envio.nombre}`, precio: c.envio.precio, orden: 999 }] : []),
    ];
    const primero = filas[0]!;
    const uno = filas.length === 1;
    return {
      campos: {
        ...base,
        // Los campos de un solo producto repiten el primero (compatibilidad); el nombre los junta a todos.
        productoId: primero.productoId, productoNombre: filas.map((f) => f.productoNombre).join(' + '), tipoProducto: primero.tipoProducto,
        tamano: primero.tamano, forrado: primero.forrado, cantidad: primero.cantidad,
        ajusteTrabajoMin: primero.ajusteTrabajoMin, ajusteHornoMin: primero.ajusteHornoMin,
        precioProducto: c.calculo.precio, total: c.total, senaPct: c.senaPct, sena: c.sena, saldo: c.saldo,
        porPorcion: uno ? primero.porPorcion : null, porcionesMin: uno ? primero.porcionesMin : null, porcionesMax: uno ? primero.porcionesMax : null,
        // Costos internos y parámetros congelados. Nunca salen en el PDF.
        calculo: JSON.stringify({
          ...c.calculo,
          productos: c.productos.map((p) => ({ id: p.producto.id, nombre: p.producto.nombre, descripcion: p.descripcion, calculo: p.calculo })),
          extras: c.extras, envio: c.envio, contexto: c.contexto,
        }),
      },
      lineas, filas,
    };
  }

  /** Reemplaza los productos del presupuesto (con sus ingredientes extra). */
  private async guardarProductos(tx: Prisma.TransactionClient, presupuestoId: number, filas: FilaProducto[]) {
    await tx.presupuestoProducto.deleteMany({ where: { presupuestoId } });
    await tx.presupuestoInsumo.deleteMany({ where: { presupuestoId } });
    for (const [orden, f] of filas.entries()) {
      const { insumos, productoId, ...resto } = f;
      await tx.presupuestoProducto.create({
        data: {
          ...resto, orden,
          presupuesto: { connect: { id: presupuestoId } },
          ...(productoId != null ? { producto: { connect: { id: productoId } } } : {}),
          insumos: { create: insumos.map((i) => ({ cantidad: i.cantidad, insumo: { connect: { id: i.insumoId } }, presupuesto: { connect: { id: presupuestoId } } })) },
        },
      });
    }
  }

  private dto(p: PresupuestoCompleto, conCalculo = true) {
    const vencido = p.estado === 'enviado' && p.validoHasta != null && p.validoHasta.getTime() < Date.now();
    const { calculo, productos, ...resto } = p;
    return {
      ...resto,
      productos: productos.map((it) => ({
        id: it.id, productoId: it.productoId, productoNombre: it.productoNombre, tipoProducto: it.tipoProducto,
        tamano: it.tamano, forrado: it.forrado, cantidad: it.cantidad, ajusteTrabajoMin: it.ajusteTrabajoMin, ajusteHornoMin: it.ajusteHornoMin,
        precio: it.precio, porPorcion: it.porPorcion, porcionesMin: it.porcionesMin, porcionesMax: it.porcionesMax,
        insumos: it.insumos.map((i) => ({ insumoId: i.insumoId, nombre: i.insumo.nombre, cantidad: i.cantidad, unidad: insumoDominio(i.insumo).unidadUso })),
      })),
      numeroLabel: numeroLabel(p.numero),
      estadoVista: vencido ? 'vencido' : p.estado,
      // Si ya es pedido, manda la fecha del pedido (los presupuestos viejos pueden haber quedado distintos).
      fechaEntrega: diaISO(p.pedido?.fechaEntrega ?? p.fechaEntrega), horaEntrega: p.pedido?.horaEntrega ?? p.horaEntrega,
      extras: p.lineas.filter((l) => l.tipo === 'extra'),
      ...(conCalculo ? { calculo: JSON.parse(calculo || '{}') } : {}),
    };
  }

  private async buscar(id: number): Promise<PresupuestoCompleto> {
    const p = await this.db.presupuesto.findUnique({ where: { id }, include: incluir });
    if (!p) throw new NoEncontrado('El presupuesto');
    return p;
  }

  async listar(f: { estado?: string; q?: string }) {
    const ps = await this.db.presupuesto.findMany({
      where: { ...(f.estado ? { estado: f.estado } : {}), ...(f.q ? { clienteNombre: { contains: f.q, mode: 'insensitive' as const } } : {}) },
      include: incluir, orderBy: { numero: 'desc' },
    });
    return ps.map((p) => this.dto(p, false));
  }

  async obtener(id: number) { return this.dto(await this.buscar(id)); }

  async crear(body: unknown) {
    const d = this.validar(body);
    const { campos: datos, lineas, filas } = await this.snapshot(d);
    const id = await this.db.$transaction(async (tx) => {
      const ultimo = await tx.presupuesto.aggregate({ _max: { numero: true } });
      const p = await tx.presupuesto.create({ data: { ...datos, numero: (ultimo._max.numero ?? 0) + 1, lineas: { create: lineas } } });
      await this.guardarProductos(tx, p.id, filas);
      return p.id;
    });
    return this.obtener(id);
  }

  async actualizar(id: number, body: unknown) {
    const actual = await this.buscar(id);
    const previo: Partial<Datos> = {
      clienteNombre: actual.clienteNombre, clienteTelefono: actual.clienteTelefono, direccion: actual.direccion,
      fechaEntrega: actual.pedido?.fechaEntrega ?? actual.fechaEntrega, horaEntrega: actual.pedido?.horaEntrega ?? actual.horaEntrega,
      productos: productosGuardados(actual), detalle: actual.detalle,
      fotoReferenciaUrl: actual.fotoReferenciaUrl, zonaEnvioId: actual.zonaEnvioId,
      extras: extrasGuardados(actual.calculo),
    };
    const d = { ...previo, ...this.validar(body, true) };
    if (actual.pedido && !d.fechaEntrega) throw new DatosInvalidos('Este presupuesto ya es un pedido: necesita fecha de entrega.');
    if (actual.estado !== 'borrador' && !d.productos?.length) throw new DatosInvalidos('Un presupuesto enviado tiene que tener al menos un producto.');
    // El pedido sigue la fecha y hora del presupuesto.
    const pedido = actual.pedido ? { update: { fechaEntrega: d.fechaEntrega!, horaEntrega: d.horaEntrega ?? '' } } : undefined;

    // Borrador: siempre con precios al día. Enviado: solo se recalcula si cambió algo que afecta el precio.
    if (actual.estado !== 'borrador' && huellaPrecio(d) === huellaPrecio(previo)) {
      const p = await this.db.presupuesto.update({
        where: { id }, include: incluir,
        data: {
          clienteNombre: d.clienteNombre, clienteTelefono: d.clienteTelefono, direccion: d.direccion,
          fechaEntrega: d.fechaEntrega ?? null, horaEntrega: d.horaEntrega, detalle: d.detalle, fotoReferenciaUrl: d.fotoReferenciaUrl ?? null, pedido,
        },
      });
      return this.dto(p);
    }
    const { campos: datos, lineas, filas } = await this.snapshot(d);
    await this.db.$transaction(async (tx) => {
      await tx.presupuesto.update({ where: { id }, data: { ...datos, pedido, lineas: { deleteMany: {}, create: lineas } } });
      await this.guardarProductos(tx, id, filas);
    });
    return this.obtener(id);
  }

  /** Generar PDF: congela el presupuesto (snapshot) y calcula la validez. */
  async enviar(id: number) {
    const p = await this.buscar(id);
    if (p.estado !== 'borrador') return this.dto(p);
    if (!p.productos.length) throw new DatosInvalidos('Elegí al menos un producto antes de generar el PDF.');
    if (!p.clienteNombre) throw new DatosInvalidos('Cargá el nombre del cliente antes de generar el PDF.');
    const negocio = await this.db.negocio.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
    const ahora = new Date();
    const vence = new Date(ahora.getTime() + negocio.validezDias * 864e5);
    return this.dto(await this.db.presupuesto.update({ where: { id }, data: { estado: 'enviado', emitidoAt: ahora, validoHasta: vence }, include: incluir }));
  }

  /** Cuando el cliente seña: crea el pedido directo en "Señado". */
  async convertir(id: number) {
    const p = await this.buscar(id);
    if (p.pedido) throw new Conflicto(`El presupuesto #${numeroLabel(p.numero)} ya es un pedido.`);
    if (p.estado === 'cancelado') throw new Conflicto('El presupuesto está cancelado. Reactivalo para convertirlo en pedido.');
    if (!p.fechaEntrega) throw new DatosInvalidos('Cargá la fecha de entrega antes de convertirlo en pedido.');
    if (p.estado === 'borrador') await this.enviar(id);
    await this.db.$transaction([
      this.db.pedido.create({ data: { presupuestoId: id, estado: 'senado', fechaEntrega: p.fechaEntrega, horaEntrega: p.horaEntrega } }),
      this.db.presupuesto.update({ where: { id }, data: { estado: 'convertido' } }),
    ]);
    return this.obtener(id);
  }

  /** El cliente no siguió: queda en el historial como cancelado. */
  async cancelar(id: number) {
    const p = await this.buscar(id);
    if (p.pedido) throw new Conflicto('Este presupuesto ya es un pedido: cancelalo desde Pedidos.');
    if (p.estado === 'borrador') throw new Conflicto('Un borrador no se envió: eliminalo directamente.');
    if (p.estado === 'cancelado') return this.dto(p);
    return this.dto(await this.db.presupuesto.update({ where: { id }, data: { estado: 'cancelado' }, include: incluir }));
  }

  /** Deshace la cancelación: vuelve a "enviado" con los mismos precios congelados. */
  async reactivar(id: number) {
    const p = await this.buscar(id);
    if (p.estado !== 'cancelado') throw new Conflicto('Solo se puede reactivar un presupuesto cancelado.');
    return this.dto(await this.db.presupuesto.update({ where: { id }, data: { estado: 'enviado' }, include: incluir }));
  }

  async duplicar(id: number) {
    const p = await this.buscar(id);
    const extras = extrasGuardados(p.calculo);
    return this.crear({
      clienteNombre: p.clienteNombre, clienteTelefono: p.clienteTelefono, direccion: p.direccion,
      fechaEntrega: diaISO(p.fechaEntrega), horaEntrega: p.horaEntrega, productos: productosGuardados(p),
      detalle: p.detalle, fotoReferenciaUrl: p.fotoReferenciaUrl, extras, zonaEnvioId: p.zonaEnvioId,
    });
  }

  async eliminar(id: number) {
    const p = await this.buscar(id);
    if (p.pedido) throw new Conflicto('No se puede borrar un presupuesto que ya es un pedido. Cancelá el pedido.');
    await this.db.presupuesto.delete({ where: { id } });
    return { archivado: false };
  }

  /** Datos para el PDF "Presupuesto de pedido": sin costos internos. */
  async documento(id: number) {
    const [p, negocio] = await Promise.all([this.buscar(id), this.db.negocio.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } })]);
    return { presupuesto: this.dto(p, false), negocio };
  }
}

export class ControladorPresupuestos extends Controlador {
  readonly ruta = '/presupuestos';
  constructor(s: ServicioPresupuestos) {
    super();
    const r = this.router;
    r.get('/', this.h((req) => s.listar({ estado: req.query.estado as string | undefined, q: req.query.q as string | undefined })));
    r.post('/', this.h(async (req, res) => { res.status(201); return s.crear(req.body); }));
    r.get('/:id', this.h((req) => s.obtener(this.id(req))));
    r.get('/:id/documento', this.h((req) => s.documento(this.id(req))));
    r.patch('/:id', this.h((req) => s.actualizar(this.id(req), req.body)));
    r.post('/:id/enviar', this.h((req) => s.enviar(this.id(req))));
    r.post('/:id/convertir', this.h((req) => s.convertir(this.id(req))));
    r.post('/:id/cancelar', this.h((req) => s.cancelar(this.id(req))));
    r.post('/:id/reactivar', this.h((req) => s.reactivar(this.id(req))));
    r.post('/:id/duplicar', this.h(async (req, res) => { res.status(201); return s.duplicar(this.id(req)); }));
    r.delete('/:id', this.h((req) => s.eliminar(this.id(req))));
  }
}
