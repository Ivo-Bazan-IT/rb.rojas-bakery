import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { DesktopHeader, MobileHeader } from '../components/Layout';
import { Avisos, Button, Card, Cargando, Chip, ErrorMsg, Field, IconButton, Segmented, Select, Vacio } from '../components/ui';
import { Icon } from '../components/Icon';
import { CampoFoto } from '../components/CampoFoto';
import { ConfirmarCancelar, ConfirmarEliminar } from '../modales/ConfirmarPresupuesto';
import { Confirmar, avisar, useModal } from '../components/Modal';
import {
  useAccionPresupuesto, useCotizacion, useEnvios, useExtras, useGuardarPresupuesto, useInsumos, usePresupuesto, useProductos,
  type ExtraElegido, type ItemCotizacion,
} from '../api/hooks';
import { TAMANO_MAX, TAMANO_MIN, TAMANO_REFERENCIA, type Forrado, type Presupuesto as P, type Producto } from '../api/tipos';
import { duracion, leerNumero, num, pesos, pesosDec } from '../lib/formato';
import { EditorSueltos, aFilasSueltos, hayRepetidos, nuevaClave, sueltosBody, type FilaSuelto } from '../modales/comun';

/** Tamaños habituales. Cualquier otro se escribe a mano. */
const SUGERIDOS = [18, 20, 22];
const MAX_PRODUCTOS = 30;

/** Un producto del presupuesto, tal como se edita. */
interface FormItem {
  key: number; productoId: number | null; tamano: string; forrado: Forrado | null; cantidad: number;
  insumos: FilaSuelto[]; ajusteTrabajo: string; ajusteHorno: string;
}
interface Form {
  clienteNombre: string; clienteTelefono: string; direccion: string; fechaEntrega: string; horaEntrega: string;
  items: FormItem[]; detalle: string; extras: ExtraElegido[]; zonaEnvioId: number | null;
}
const itemVacio = (d?: Partial<FormItem>): FormItem => ({
  key: nuevaClave(), productoId: null, tamano: String(TAMANO_REFERENCIA), forrado: null, cantidad: 1, insumos: [], ajusteTrabajo: '', ajusteHorno: '', ...d,
});
const VACIO: Form = {
  clienteNombre: '', clienteTelefono: '', direccion: '', fechaEntrega: '', horaEntrega: '',
  items: [itemVacio()], detalle: '', extras: [], zonaEnvioId: null,
};
const desde = (p: P): Form => ({
  clienteNombre: p.clienteNombre, clienteTelefono: p.clienteTelefono, direccion: p.direccion, fechaEntrega: p.fechaEntrega ?? '',
  horaEntrega: p.horaEntrega, detalle: p.detalle, zonaEnvioId: p.zonaEnvioId,
  extras: p.calculo?.extras?.map((e) => ({ id: e.id, cantidad: e.cantidad ?? 1 })) ?? [],
  items: p.productos.length
    ? p.productos.map((it) => itemVacio({
      productoId: it.productoId, tamano: String(it.tamano ?? TAMANO_REFERENCIA), forrado: it.forrado, cantidad: it.cantidad ?? 1,
      insumos: aFilasSueltos(it.insumos ?? []),
      ajusteTrabajo: it.ajusteTrabajoMin ? String(it.ajusteTrabajoMin) : '', ajusteHorno: it.ajusteHornoMin ? String(it.ajusteHornoMin) : '',
    }))
    : [itemVacio()],
});
/** Los ítems sin producto elegido no cuentan. */
const elegidos = (x: Form) => x.items.filter((it) => it.productoId != null);
/** Un ítem sin las claves internas de sus filas. */
const huellaItem = (it: FormItem) => [
  it.productoId, it.tamano.trim(), it.forrado, it.cantidad,
  sueltosBody(it.insumos).sort((a, b) => a.insumoId - b.insumoId).map((i) => [i.insumoId, i.cantidad]),
  ajusteNum(it.ajusteTrabajo), ajusteNum(it.ajusteHorno),
];
/** Lo que define el precio. Si no cambia, un presupuesto enviado conserva sus montos (igual que en el backend). */
const huellaPrecio = (x: Form) => JSON.stringify([
  elegidos(x).map(huellaItem), x.zonaEnvioId, [...x.extras].sort((a, b) => a.id - b.id).map((e) => [e.id, e.cantidad]),
]);
/** Todo el formulario, sin las claves internas de las filas. */
const huellaForm = (x: Form) => JSON.stringify({ ...x, items: elegidos(x).map(huellaItem), extras: [...x.extras].sort((a, b) => a.id - b.id) });

/** Cambia las unidades de un extra; con 0 se saca de la lista. */
const conCantidad = (l: ExtraElegido[], id: number, cantidad: number): ExtraElegido[] => {
  const n = Math.max(0, Math.min(MAX_EXTRA, Math.round(cantidad) || 0));
  if (!n) return l.filter((e) => e.id !== id);
  return l.some((e) => e.id === id) ? l.map((e) => (e.id === id ? { id, cantidad: n } : e)) : [...l, { id, cantidad: n }];
};
const MAX_EXTRA = 999;
/** "-10" → −10 minutos. Vacío = 0. */
const ajusteNum = (s: string) => Math.round(leerNumero(s.replace(/^\s*-/, ''))) * (s.trim().startsWith('-') ? -1 : 1);
/** Diámetro válido (entero de 10 a 40 cm) o null. */
const leerTamano = (s: string) => {
  const n = Number(s.trim());
  return Number.isInteger(n) && n >= TAMANO_MIN && n <= TAMANO_MAX ? n : null;
};
const forradosDe = (p: Producto | null | undefined) => (['buttercream', 'pasta'] as Forrado[]).filter((x) => p?.recetas.some((r) => r.rol === `forrado_${x}`));

/** Lo que se sabe de un ítem con su producto del catálogo: opciones efectivas y errores. */
function analizar(it: FormItem, productos: Producto[] | undefined) {
  const producto = productos?.find((p) => p.id === it.productoId) ?? null;
  const forrados = forradosDe(producto);
  // Torta con una receta que no escala: un solo tamaño, no se pregunta.
  const conTamano = producto?.tipo === 'torta' && !producto.recetaSinEscala;
  const tamano = leerTamano(it.tamano);
  const tamanoInvalido = conTamano && tamano == null;
  const repetido = hayRepetidos(it.insumos);
  const cantidadInvalida = producto?.tipo === 'mesa_dulce' && !(it.cantidad >= 1);
  const body: ItemCotizacion | null = producto && !tamanoInvalido && !repetido && !cantidadInvalida ? {
    productoId: producto.id,
    tamano: conTamano ? tamano : null,
    forrado: producto.tipo === 'torta' ? (it.forrado ?? forrados[0] ?? null) : null,
    cantidad: producto.tipo === 'mesa_dulce' ? it.cantidad : null,
    insumos: sueltosBody(it.insumos), ajusteTrabajoMin: ajusteNum(it.ajusteTrabajo), ajusteHornoMin: ajusteNum(it.ajusteHorno),
  } : null;
  return { producto, forrados, conTamano, tamano, tamanoInvalido, repetido, body };
}

/** Un producto del presupuesto: cuál, tamaño, forrado o unidades, y sus ajustes (ingredientes extra y tiempo). */
function EditorItem({ it, n, total, productos, insumos, precio, porciones, onChange, onQuitar }: {
  it: FormItem; n: number; total: number; productos: Producto[]; insumos: NonNullable<ReturnType<typeof useInsumos>['data']>;
  precio: number | null; porciones: [number, number] | null;
  onChange: (d: Partial<FormItem>) => void; onQuitar: () => void;
}) {
  const { producto, forrados, conTamano, tamano, tamanoInvalido } = analizar(it, productos);
  const conAjustes = it.insumos.length > 0 || !!it.ajusteTrabajo.trim() || !!it.ajusteHorno.trim();
  const [ajustes, setAjustes] = useState(conAjustes);
  const id = (s: string) => `i${it.key}-${s}`;
  return (
    <div className="presu-item">
      <div className="presu-item__head">
        <span className="etiqueta">{total > 1 ? `Producto ${n}` : 'Producto'}</span>
        <span className="presu-item__precio tab">{precio != null ? pesos(precio) : ''}</span>
        {total > 1 && <IconButton icon="basura" label={`Quitar producto ${n}`} onClick={onQuitar} />}
      </div>
      <Select id={id('p')} label="Producto del catálogo" value={String(it.productoId ?? '')}
        onChange={(v) => {
          const p = productos.find((x) => x.id === Number(v));
          onChange({ productoId: p?.id ?? null, forrado: forradosDe(p)[0] ?? null });
        }}
        options={[{ value: '', label: 'Elegí un producto' }, ...productos.map((p) => ({ value: String(p.id), label: `${p.nombre} · ${p.tipoLabel}` }))]} />
      {conTamano && (
        <div className="field">
          <span className="field__label">Tamaño</span>
          <div className="chips" role="group" aria-label="Tamaño">
            {SUGERIDOS.map((t) => (
              <Chip key={t} active={tamano === t} onClick={() => onChange({ tamano: String(t) })}>{t} cm{t === TAMANO_REFERENCIA ? ' · referencia' : ''}</Chip>
            ))}
          </div>
          <Field id={id('t')} label="Diámetro" type="number" min={TAMANO_MIN} max={TAMANO_MAX} suffix="cm" inputMode="numeric" value={it.tamano}
            help={tamanoInvalido ? `Escribí un número entero de ${TAMANO_MIN} a ${TAMANO_MAX} cm.`
              : `Las recetas están cargadas para ${TAMANO_REFERENCIA} cm; el precio se escala al diámetro elegido.${porciones ? ` Rinde ${porciones[0]}–${porciones[1]} porciones.` : ''}`}
            onChange={(e) => onChange({ tamano: e.target.value })} />
        </div>
      )}
      {producto?.tipo === 'torta' && producto.recetaSinEscala && (
        <p className="sec">Tamaño único: «{producto.recetaSinEscala}» no escala, así que esta torta tiene un solo precio.</p>
      )}
      {producto?.tipo === 'torta' && forrados.length > 1 && (
        <div className="field">
          <span className="field__label">Forrado</span>
          <Segmented<Forrado> label="Forrado" value={it.forrado ?? forrados[0]!} onChange={(v) => onChange({ forrado: v })}
            options={[{ value: 'buttercream', label: 'Buttercream' }, { value: 'pasta', label: 'Pasta' }]} />
        </div>
      )}
      {producto?.tipo === 'mesa_dulce' && (
        <Field id={id('c')} label="Cantidad" type="number" min={1} max={9999} suffix="u" value={it.cantidad || ''}
          help={it.cantidad >= 1 ? 'Cuántos de este producto. Si el producto ya trae sus unidades (ej.: caja de 4), 1 = una caja.' : 'Escribí 1 o más.'}
          onChange={(e) => onChange({ cantidad: Math.max(0, Math.min(9999, Math.round(Number(e.target.value)) || 0)) })} />
      )}
      {producto && (
        <div className="col" style={{ gap: 12 }}>
          <div>
            <Button variant="ghost" icon={ajustes ? 'abajo' : 'derecha'} onClick={() => setAjustes(!ajustes)} aria-expanded={ajustes}>
              Ajustes de este producto{conAjustes && !ajustes ? ' (con cambios)' : ''}
            </Button>
          </div>
          {ajustes && (
            <>
              <div className="field">
                <span className="field__label">Ingredientes extra</span>
                <p className="field__ayuda">Lo que este producto lleva de más (frutas, decoración, otro relleno…). Se suma al costo de ingredientes, con tu margen.</p>
                {insumos.length === 0 && <p className="sec">Todavía no hay insumos cargados.</p>}
                <EditorSueltos filas={it.insumos} onChange={(insumos) => onChange({ insumos })} insumos={insumos} textoTotal="Ingredientes extra" />
              </div>
              <div className="form-grid">
                <Field id={id('at')} label="Trabajo (± min)" inputMode="numeric" placeholder="0" value={it.ajusteTrabajo}
                  help="Diferencia con el tiempo del producto. Ej.: 30, o −15." onChange={(e) => onChange({ ajusteTrabajo: e.target.value })} />
                <Field id={id('ah')} label="Horno/heladera (± min)" inputMode="numeric" placeholder="0" value={it.ajusteHorno}
                  help={conTamano && tamano !== TAMANO_REFERENCIA ? 'Un tamaño distinto de 20 cm suele tardar más o menos.' : undefined}
                  onChange={(e) => onChange({ ajusteHorno: e.target.value })} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function Presupuesto() {
  const { id: idParam } = useParams();
  const id = idParam && idParam !== 'nuevo' ? Number(idParam) : null;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const existente = usePresupuesto(id);
  const productos = useProductos();
  const extras = useExtras();
  const envios = useEnvios();
  const insumos = useInsumos();
  const guardar = useGuardarPresupuesto();
  const enviar = useAccionPresupuesto('enviar');
  const duplicar = useAccionPresupuesto('duplicar');
  const reactivar = useAccionPresupuesto('reactivar');
  const cancelarM = useModal();
  const eliminarM = useModal();
  const [f, setF] = useState<Form>(VACIO);
  const [cargado, setCargado] = useState<number | null>(null);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const setItem = (key: number, d: Partial<FormItem>) => setF((x) => ({ ...x, items: x.items.map((it) => (it.key === key ? { ...it, ...d } : it)) }));

  // Al abrir un presupuesto guardado, se carga en el formulario una sola vez.
  useEffect(() => {
    if (existente.data && cargado !== existente.data.id) { setF(desde(existente.data)); setCargado(existente.data.id); }
  }, [existente.data, cargado]);
  // "Presupuestar este producto" desde el catálogo llega con ?producto=id.
  useEffect(() => {
    const pid = Number(params.get('producto'));
    const p = productos.data?.find((x) => x.id === pid);
    if (!id && p && f.items.length === 1 && f.items[0]!.productoId == null) {
      setF((x) => ({ ...x, items: [{ ...x.items[0]!, productoId: p.id, forrado: forradosDe(p)[0] ?? null }] }));
    }
  }, [params, productos.data, id, f.items]);
  // Entrega por defecto: "Retira el cliente".
  useEffect(() => {
    if (!id && f.zonaEnvioId == null && envios.data?.length) set({ zonaEnvioId: (envios.data.find((e) => e.esRetiro) ?? envios.data[0])!.id });
  }, [envios.data, id, f.zonaEnvioId]);

  const analisis = useMemo(() => elegidos(f).map((it) => analizar(it, productos.data)), [f, productos.data]);
  const hayProducto = analisis.length > 0;
  // Algún producto con un dato a corregir (tamaño o ingrediente repetido): no se calcula ni se guarda.
  const invalido = analisis.some((a) => a.producto && !a.body);
  const items = useMemo(() => analisis.flatMap((a) => (a.body ? [a.body] : [])), [analisis]);
  // Enviado (o vencido, cancelado, pedido): se edita igual, pero conserva sus montos salvo que cambie algo del precio.
  const enviado = !!existente.data && existente.data.estado !== 'borrador';
  const guardado = useMemo(() => (existente.data ? desde(existente.data) : null), [existente.data]);
  const cambiaPrecio = enviado && !!guardado && huellaPrecio(f) !== huellaPrecio(guardado);
  const congelado = enviado && !cambiaPrecio;
  const sinGuardar = !guardado || huellaForm(f) !== huellaForm(guardado);

  const opciones = useMemo(() => (items.length && !invalido ? { productos: items, extras: f.extras, zonaEnvioId: f.zonaEnvioId } : null),
    [items, invalido, f.extras, f.zonaEnvioId]);
  const cot = useCotizacion(congelado ? null : opciones);
  const c = cot.data;

  const cuerpo = () => ({
    clienteNombre: f.clienteNombre, clienteTelefono: f.clienteTelefono, direccion: f.direccion,
    fechaEntrega: f.fechaEntrega || null, horaEntrega: f.horaEntrega, detalle: f.detalle,
    extras: f.extras, zonaEnvioId: f.zonaEnvioId, productos: items,
  });
  const onGuardar = () => guardar.mutate({ id, ...cuerpo() }, {
    onSuccess: (p) => { avisar(cambiaPrecio ? `Presupuesto guardado · nuevo total ${pesos(p.total)}` : 'Presupuesto guardado'); if (!id) navigate(`/presupuestos/${p.id}`, { replace: true }); },
  });
  const confirmarPdf = useModal();
  const onPdf = async () => {
    if (!enviado) { confirmarPdf.abrir(); return; }
    // Enviado con cambios sin guardar: se guardan antes, así el PDF sale actualizado.
    if (sinGuardar) await guardar.mutateAsync({ id, ...cuerpo() });
    navigate(`/presupuestos/${id}/pdf`);
  };
  const generarPdf = async () => {
    const p = await guardar.mutateAsync({ id, ...cuerpo() });
    await enviar.mutateAsync(p.id);
    navigate(`/presupuestos/${p.id}/pdf`);
  };
  const onDuplicar = () => duplicar.mutate(id!, { onSuccess: (p) => { avisar(`Copia creada: #${p.numeroLabel}`); navigate(`/presupuestos/${p.id}`); } });
  const ocupado = guardar.isPending || enviar.isPending || invalido || (enviado && !hayProducto);
  const numero = existente.data ? `#${existente.data.numeroLabel}` : 'Nuevo';
  const titulo = id ? `Presupuesto ${numero}` : 'Nuevo presupuesto';

  if (id && existente.isPending) return <div className="page"><Cargando /></div>;
  if (id && existente.error) return <div className="page"><ErrorMsg error={existente.error} /></div>;

  // Precio de cada producto elegido: el congelado o el de la cotización (en el mismo orden).
  const preciosItems = congelado ? existente.data!.productos.map((x) => x.precio) : (c?.productos.map((x) => x.calculo.precio) ?? []);
  const porcionesItems = congelado
    ? existente.data!.productos.map((x): [number, number] | null => (x.porcionesMin ? [x.porcionesMin, x.porcionesMax ?? x.porcionesMin] : null))
    : (c?.productos.map((x) => x.calculo.porciones) ?? []);
  const posicion = (key: number) => elegidos(f).findIndex((it) => it.key === key);

  const cliente = (
    <Card as="section">
      <h2>Cliente</h2>
      <div className="form-grid">
        <Field id="c1" label="Nombre" value={f.clienteNombre} onChange={(e) => set({ clienteNombre: e.target.value })} />
        <Field id="c2" label="WhatsApp" value={f.clienteTelefono} inputMode="tel" onChange={(e) => set({ clienteTelefono: e.target.value })} />
        <Field id="c3" label="Fecha de entrega" type="date" value={f.fechaEntrega} onChange={(e) => set({ fechaEntrega: e.target.value })} />
        <Field id="c4" label="Hora" type="time" value={f.horaEntrega} onChange={(e) => set({ horaEntrega: e.target.value })} />
      </div>
      <Select id="c5" label="Entrega" value={String(f.zonaEnvioId ?? '')} onChange={(v) => set({ zonaEnvioId: Number(v) || null })}
        options={(envios.data ?? []).map((e) => ({
          value: String(e.id),
          label: e.esRetiro ? e.nombre : e.precio == null ? `Envío · ${e.nombre} (precio sin cargar)` : `Envío · ${e.nombre} (${pesos(e.precio)})`,
        }))} />
      {!envios.data?.find((e) => e.id === f.zonaEnvioId)?.esRetiro && (
        <Field id="c7" label="Dirección" value={f.direccion} onChange={(e) => set({ direccion: e.target.value })} />
      )}
    </Card>
  );

  const productosCard = (
    <Card as="section">
      <h2>{f.items.length > 1 ? `Productos (${f.items.length})` : 'Producto'}</h2>
      {productos.data && productos.data.length === 0 ? (
        <Vacio titulo="Todavía no hay productos" accion={<Button variant="soft" to="/catalogo">Ir al catálogo</Button>}>
          Cargá insumos, recetas base y productos para poder presupuestar.
        </Vacio>
      ) : (
        <>
          {f.items.map((it, i) => {
            const j = posicion(it.key);
            return (
              <EditorItem key={it.key} it={it} n={i + 1} total={f.items.length} productos={productos.data ?? []} insumos={insumos.data ?? []}
                precio={j >= 0 ? (preciosItems[j] ?? null) : null} porciones={j >= 0 ? (porcionesItems[j] ?? null) : null}
                onChange={(d) => setItem(it.key, d)}
                onQuitar={() => set({ items: f.items.filter((x) => x.key !== it.key) })} />
            );
          })}
          <div>
            <Button variant="soft" icon="sumar" disabled={f.items.length >= MAX_PRODUCTOS}
              onClick={() => set({ items: [...f.items, itemVacio()] })}>Agregar otro producto</Button>
          </div>
        </>
      )}
    </Card>
  );

  const extrasCard = (
    <Card as="section">
      <h2>Extras</h2>
      <div className="field">
        <span className="field__label">Para todo el pedido (precio final)</span>
        {extras.data?.length ? (
          <div className="extras-lista" role="group" aria-label="Extras">
            {extras.data.map((e) => {
              const n = f.extras.find((x) => x.id === e.id)?.cantidad ?? 0;
              const cambiar = (v: number) => set({ extras: conCantidad(f.extras, e.id, v) });
              return (
                <div key={e.id} className={`extra-fila${n ? ' is-activo' : ''}`}>
                  <div className="grow">
                    <div className="extra-fila__nombre">{e.nombre}</div>
                    <div className="sec-14">{pesos(e.precio)} c/u{n > 1 ? ` · ${pesos(e.precio * n)}` : ''}</div>
                  </div>
                  <div className="stepper">
                    <button type="button" className="stepper__btn" aria-label={`Quitar una unidad de ${e.nombre}`} disabled={n === 0} onClick={() => cambiar(n - 1)}>
                      <Icon name="restar" size={18} />
                    </button>
                    <input className="stepper__num tab" inputMode="numeric" aria-label={`Unidades de ${e.nombre}`} value={n}
                      onFocus={(ev) => ev.target.select()} onChange={(ev) => cambiar(Number(ev.target.value.replace(/\D/g, '')))} />
                    <button type="button" className="stepper__btn" aria-label={`Agregar una unidad de ${e.nombre}`} disabled={n >= MAX_EXTRA} onClick={() => cambiar(n + 1)}>
                      <Icon name="sumar" size={18} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <span className="sec">No hay extras cargados. Se agregan en Costos y ajustes → Tarifarios.</span>}
      </div>
    </Card>
  );

  const detalle = (
    <Card as="section">
      <h2>Detalle para el cliente</h2>
      <Field id="n1" label="Sabores y decoración" value={f.detalle} onChange={(e) => set({ detalle: e.target.value })} />
    </Card>
  );

  // Para subir la foto el presupuesto tiene que existir: si es nuevo, se guarda primero.
  const prepararId = async () => {
    const p = await guardar.mutateAsync({ id, ...cuerpo() });
    if (!id) navigate(`/presupuestos/${p.id}`, { replace: true });
    return p.id;
  };
  const foto = (
    <Card as="section" className="o-foto">
      <h2>Foto de referencia del cliente</h2>
      <CampoFoto recurso="presupuestos" id={id ?? undefined} url={existente.data?.fotoReferenciaUrl} alt="foto de referencia" clase="foto-ref__img"
        prepararId={prepararId} ayuda="La que te mandó el cliente. Sale en el PDF del presupuesto." />
    </Card>
  );

  // Si el presupuesto ya se envió, se muestran los montos congelados.
  const k = congelado ? existente.data!.calculo : c?.calculo;
  const total = congelado ? existente.data!.total : c?.total;
  const sena = congelado ? existente.data!.sena : c?.sena;
  const senaPct = congelado ? existente.data!.senaPct : c?.senaPct;
  const lineasProducto = congelado
    ? existente.data!.lineas.filter((l) => l.tipo === 'producto').map((l) => ({ id: l.id, nombre: l.descripcion, precio: l.precio }))
    : (c?.productos ?? []).map((p, i) => ({ id: i, nombre: p.descripcion, precio: p.calculo.precio }));
  const lineasExtra = congelado
    ? existente.data!.lineas.filter((l) => l.tipo !== 'producto').map((l) => ({ id: l.id, nombre: l.descripcion, precio: l.precio }))
    : [...(c?.extras ?? []).map((e) => ({ ...e, nombre: e.cantidad > 1 ? `${e.nombre} × ${e.cantidad} (${pesos(e.precioUnitario)} c/u)` : e.nombre })), ...(c?.envio ? [{ id: -1, nombre: c.envio.esRetiro ? 'Retira el cliente' : `Envío ${c.envio.nombre}`, precio: c.envio.precio }] : [])];
  const varios = lineasProducto.length > 1;

  const calculo = (
    <Card as="section" className="o-calc">
      <h2>Cálculo</h2>
      {!hayProducto && <p className="sec">Elegí un producto para ver el cálculo.</p>}
      {cambiaPrecio && (
        <div className="nota nota--aviso" role="status">
          <Icon name="reloj" size={16} />
          <span>Cambiaste algo que afecta el precio: se recalcula con los costos de hoy. Antes: <strong>{pesos(existente.data!.total)}</strong>{total != null ? <> · ahora: <strong>{pesos(total)}</strong></> : null}. Se aplica al guardar.</span>
        </div>
      )}
      <ErrorMsg error={cot.error} />
      {k && (
        <>
          <Avisos avisos={k.avisos} />
          <div className="desglose">
            <div className="fila"><span>Ingredientes{!varios && k.tamano ? ` (${k.tamano} cm)` : !varios && k.tamanoUnico ? ' (tamaño único)' : ''}</span><span>{pesos(k.ingredientes)}</span></div>
            {k.sueltos?.filter((x) => x.origen === 'presupuesto').map((x, i) => (
              <div className="fila sec-14" key={`s${i}`}><span>· incluye {x.nombre} ({num(x.cantidad, x.cantidad % 1 ? 2 : 0)} {x.unidad})</span><span>{pesosDec(x.costo)}</span></div>
            ))}
            <div className="fila"><span>Servicios: luz, gas, agua ({duracion(k.trabajoMin)} trabajo · {duracion(k.hornoMin)} horno/heladera)</span><span>{pesos(k.servicios)}</span></div>
            <div className="fila"><span>Gastos del negocio</span><span>{pesos(k.gastosNegocio)}</span></div>
            <div className="fila"><span>Mano de obra ({duracion(k.trabajoMin)}{k.trabajoMin > 0 && k.manoDeObra > 0 ? ` × ${pesos(k.manoDeObra / (k.trabajoMin / 60))} la hora` : ''})</span><span>{pesos(k.manoDeObra)}</span></div>
            <div className="divisor" />
            <div className="fila fuerte"><span>Costo total</span><span>{pesos(k.costoTotal)}</span></div>
            <div className="fila"><span>Ganancia {num(c?.contexto.margenPct ?? existente.data?.calculo?.contexto?.margenPct ?? 30)}%</span><span>{pesos(k.ganancia)}</span></div>
            {varios && lineasProducto.map((l) => <div className="fila sec-14" key={`p${l.id}`}><span>{l.nombre}</span><span>{pesos(l.precio)}</span></div>)}
            <div className="fila fuerte"><span>{varios ? 'Productos (cada uno redondeado)' : 'Producto (redondeado)'}</span><span>{pesos(k.precio)}</span></div>
            {lineasExtra.map((e) => <div className="fila" key={e.id}><span>{e.nombre}</span><span>{pesos(e.precio)}</span></div>)}
          </div>
          <div className="total-caja">
            <div className="fila"><span className="strong">Total al cliente</span><span className="total-caja__monto">{pesos(total)}</span></div>
            <div className="fila sec-14"><span>Seña {num(senaPct ?? 0)}%</span><span>{pesos(sena)}</span></div>
            {k.porPorcion != null && (
              <div className="fila sec-14">
                <span>{k.unidades ? 'Por unidad' : 'Por porción (referencia)'}</span>
                <span>{k.unidades ? `$${num(k.porPorcion / 100, 2)}` : `${pesos(k.porPorcion)} · ÷ ${k.porciones?.[0]}`}</span>
              </div>
            )}
          </div>
        </>
      )}
      <div className="nota"><Icon name="candado" size={16} />El desglose es solo para vos. No sale en el PDF.</div>
    </Card>
  );

  return (
    <>
      <MobileHeader title={titulo} back="/presupuestos" />
      <div className="page">
        <DesktopHeader title={titulo} miga="Presupuestos" sub={existente.data ? `${numero} · ${({ borrador: 'borrador', enviado: 'enviado', vencido: 'vencido', convertido: 'ya es un pedido', cancelado: 'cancelado' } as const)[existente.data.estadoVista]}` : 'Borrador sin guardar'}>
          {enviado && <Button variant="ghost" icon="copiar" onClick={onDuplicar} disabled={duplicar.isPending}>Duplicar</Button>}
          <Button variant="secondary" onClick={onGuardar} disabled={ocupado || (enviado && !sinGuardar)}>Guardar</Button>
          <Button icon="descargar" onClick={onPdf} disabled={ocupado || !hayProducto}>{enviado ? 'Ver PDF' : 'Generar PDF'}</Button>
        </DesktopHeader>
        {enviado && (() => {
          const e = existente.data!;
          const titulo = e.estado === 'convertido' ? 'Este presupuesto ya es un pedido'
            : e.estado === 'cancelado' ? 'Este presupuesto está cancelado' : 'Este presupuesto ya se envió';
          const texto = e.estado === 'convertido' ? 'Lo podés seguir editando: los cambios se ven en el pedido. Para cancelarlo, cambiá el estado en Pedidos.'
            : e.estado === 'cancelado' ? 'El cliente no siguió. Si vuelve, reactivalo con los mismos precios.'
              : 'Lo podés editar. Los precios se mantienen salvo que cambies los productos, sus ajustes, los extras o el envío.';
          return (
            <div className="alerta" role="status">
              <Icon name={e.estado === 'cancelado' ? 'cerrar' : 'lapiz'} size={20} />
              <div className="alerta__texto col" style={{ gap: 8 }}>
                <div>
                  <div className="strong">{titulo}</div>
                  <div className="sec">{texto} <Link to={e.estado === 'convertido' ? '/pedidos' : `/presupuestos/${id}/pdf`}>{e.estado === 'convertido' ? 'Ir a Pedidos' : 'Ver PDF'}</Link></div>
                </div>
                {e.estado !== 'convertido' && (
                  <div className="fila" style={{ justifyContent: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                    {e.estado === 'cancelado'
                      ? <Button variant="soft" icon="volver" disabled={reactivar.isPending}
                        onClick={() => reactivar.mutate(e.id, { onSuccess: () => avisar('Presupuesto reactivado') })}>Reactivar</Button>
                      : <Button variant="secondary" icon="cerrar" onClick={() => cancelarM.abrir()}>Cancelar presupuesto</Button>}
                    <Button variant="ghost" icon="basura" onClick={() => eliminarM.abrir()}>Eliminar</Button>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
        {!enviado && existente.data && (
          <div><Button variant="ghost" icon="basura" onClick={() => eliminarM.abrir()}>Eliminar borrador</Button></div>
        )}
        <ErrorMsg error={guardar.error ?? enviar.error ?? duplicar.error ?? reactivar.error} />
        <div className="presu-cols">
          <div className="col presu-form" style={{ gap: 'var(--rb-space-6)' }}>
            {cliente}{productosCard}{extrasCard}{detalle}
          </div>
          <div className="col presu-lado" style={{ gap: 'var(--rb-space-6)' }}>
            {calculo}{foto}
          </div>
        </div>
      </div>
      <div className="barra-total">
        <div className="grow"><div className="sec">Total</div><div className="barra-total__monto">{pesos(total ?? 0)}</div></div>
        <Button variant="secondary" onClick={onGuardar} disabled={ocupado || (enviado && !sinGuardar)}>Guardar</Button>
        <Button icon="descargar" onClick={onPdf} disabled={ocupado || !hayProducto}>{enviado ? 'PDF' : 'Generar PDF'}</Button>
      </div>
      <ConfirmarCancelar abierto={cancelarM.abierto} onCerrar={cancelarM.cerrar} p={existente.data} />
      <ConfirmarEliminar abierto={eliminarM.abierto} onCerrar={eliminarM.cerrar} p={existente.data} onListo={() => navigate('/presupuestos', { replace: true })} />
      <Confirmar abierto={confirmarPdf.abierto} onCerrar={confirmarPdf.cerrar} titulo="¿Generar el PDF?" accion="Generar PDF" icono="candado" onConfirmar={generarPdf}>
        <p>El presupuesto pasa a <strong>enviado</strong> y sus precios quedan congelados{total != null ? <> en <strong>{pesos(total)}</strong></> : null}.</p>
        <p className="sec">Si después cambia un costo, este presupuesto no se modifica. Para cambiarlo vas a poder duplicarlo.</p>
      </Confirmar>
    </>
  );
}
