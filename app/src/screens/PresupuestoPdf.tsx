import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Button, Cargando, ErrorMsg } from '../components/ui';
import { Icon } from '../components/Icon';
import { useDocumento } from '../api/hooks';
import type { ItemPresupuesto, LineaPresupuesto } from '../api/tipos';
import { fechaNum, num, pesos } from '../lib/formato';
import logoMarca from '../design/assets/logo-rb-rojo.png';

const falta = (v: string, que: string) => v || `[${que}]`;
/** Porciones o unidades y forrado de un producto: "Rinde 30 a 35 porciones · forrado de buttercream". */
const subtitulo = (it: ItemPresupuesto | undefined) => {
  if (!it) return '';
  const forrado = it.forrado === 'pasta' ? 'forrado de pasta de azúcar' : it.forrado === 'buttercream' ? 'forrado de buttercream' : '';
  const rinde = it.porcionesMin ? `Rinde ${it.porcionesMin} a ${it.porcionesMax} porciones` : it.cantidad && it.cantidad > 1 ? `${it.cantidad} unidades` : '';
  return [rinde, forrado].filter(Boolean).join(' · ');
};
/** Unidades de un extra: su descripción termina en "× N" cuando son varias. */
const unidades = (l: LineaPresupuesto) => (l.tipo === 'extra' ? Number(/ × (\d+)$/.exec(l.descripcion)?.[1] ?? 1) : 1);

/* Presupuesto de pedido (A4, 794 px). Nunca muestra costos internos: usa /documento, que no los trae. */
export default function PresupuestoPdf() {
  const { numero } = useParams();
  const id = Number(numero);
  const doc = useDocumento(id);
  const wrap = useRef<HTMLDivElement>(null);
  const [escala, setEscala] = useState(1);

  useEffect(() => {
    const ajustar = () => setEscala(Math.min(1, (wrap.current?.clientWidth ?? 794) / 794));
    ajustar();
    window.addEventListener('resize', ajustar);
    return () => window.removeEventListener('resize', ajustar);
  }, [doc.data]);

  if (doc.isPending) return <div className="page"><Cargando /></div>;
  if (doc.error) return <div className="page"><ErrorMsg error={doc.error} /><Button variant="ghost" icon="volver" to="/presupuestos">Volver</Button></div>;

  const { presupuesto: p, negocio: n } = doc.data;
  // Las líneas de producto van en el mismo orden que los productos del presupuesto.
  const lineasProducto = p.lineas.filter((l) => l.tipo === 'producto');
  const otras = p.lineas.filter((l) => l.tipo !== 'producto');
  const envio = p.lineas.find((l) => l.tipo === 'envio');
  const unidadesUnico = p.productos.length === 1 ? p.productos[0]!.cantidad : null;
  const emitido = p.emitidoAt ? fechaNum(p.emitidoAt) : fechaNum(new Date());
  const entrega = p.fechaEntrega ? `${fechaNum(p.fechaEntrega)}${p.horaEntrega ? ` · ${p.horaEntrega}` : ''}` : '[FECHA DE ENTREGA]';

  return (
    <div className="pdf-pantalla">
      <div className="pdf-toolbar">
        <Button variant="ghost" icon="volver" to={p.estado === 'borrador' ? `/presupuestos/${p.id}` : '/presupuestos'}>Volver</Button>
        <Button icon="imprimir" onClick={() => window.print()}>Imprimir o guardar PDF</Button>
      </div>
      <div className="pdf-wrap" ref={wrap} style={{ height: 1123 * escala }}>
        <article className="pdf" style={{ transform: `scale(${escala})` }} aria-label="Presupuesto de pedido">
          <header className="pdf__head">
            <img src={n.logoUrl ?? logoMarca} alt={`Logo de ${n.nombre}`} className="pdf__logo" />
            <div className="grow">
              <h1 className="pdf__titulo">Presupuesto de pedido</h1>
              <div className="pdf__contacto">{[n.instagram, n.whatsapp && `WhatsApp ${n.whatsapp}`, n.zona].filter(Boolean).join(' · ')}</div>
            </div>
            <div className="pdf__numero"><span>N.º</span><strong>{p.numeroLabel}</strong></div>
          </header>
          <svg className="pdf__ola" aria-hidden="true" width="794" height="24" viewBox="0 0 794 24" preserveAspectRatio="none">
            <path d="M0 0 H794 V12 C 700 24, 560 0, 397 12 S 100 24, 0 12 Z" />
          </svg>

          <div className="pdf__cuerpo">
            <div className="pdf__tres">
              <div><div className="etiqueta">Cliente</div><p className="pdf__dato">{falta(p.clienteNombre, 'NOMBRE')}</p><div className="pdf__sub">{p.clienteTelefono}</div></div>
              <div><div className="etiqueta">Entrega</div><p className="pdf__dato">{entrega}</p>
                <div className="pdf__sub">{envio ? (envio.descripcion === 'Retira el cliente' ? 'Retira el cliente' : `${envio.descripcion}${p.direccion ? ` · ${p.direccion}` : ''}`) : ''}</div></div>
              <div><div className="etiqueta">Emitido</div><p className="pdf__dato">{emitido}</p>
                <div className="pdf__sub">{p.validoHasta ? `Válido hasta el ${fechaNum(p.validoHasta)}` : `Válido por ${n.validezDias} días`}</div></div>
            </div>

            <div className="pdf__detalle">
              <div className="grow">
                <div className="etiqueta">Detalle del pedido</div>
                {lineasProducto.map((l, i) => {
                  const sub = subtitulo(p.productos[i]);
                  return (
                    <div className="pdf__linea" key={l.id}>
                      <div className="grow">
                        <div className="pdf__item">{l.descripcion}</div>
                        {sub && <div className="pdf__sub">{sub}</div>}
                      </div>
                      <div className="pdf__item tab">{pesos(l.precio)}</div>
                    </div>
                  );
                })}
                {p.detalle && <div className="pdf__sub">{p.detalle}</div>}
                {otras.map((l) => (
                  <div className="pdf__linea" key={l.id}>
                    <div className="grow">
                      <div className="pdf__item">{l.descripcion}</div>
                      {unidades(l) > 1 && <div className="pdf__sub">{unidades(l)} u × {pesos(l.precio / unidades(l))} c/u</div>}
                    </div>
                    <div className="pdf__item tab">{pesos(l.precio)}</div>
                  </div>
                ))}
              </div>
              <div className="pdf__foto">
                <div className="etiqueta">Foto de referencia</div>
                {p.fotoReferenciaUrl
                  ? <img src={p.fotoReferenciaUrl} alt="Foto de referencia enviada por el cliente" className="pdf__foto-img" />
                  : <div role="img" aria-label="Sin foto de referencia" className="pdf__foto-img"><Icon name="imagen" size={36} /></div>}
                <div className="pdf__sub">{p.fotoReferenciaUrl ? 'Foto enviada por el cliente' : 'Sin foto de referencia'}</div>
              </div>
            </div>

            <div className="pdf__dos">
              <div className="pdf__total">
                <div className="fila"><span className="pdf__total-label">Total</span><span className="pdf__total-monto">{pesos(p.total)}</span></div>
                <div className="fila strong"><span>Seña para confirmar ({num(p.senaPct)}%)</span><span className="tab">{pesos(p.sena)}</span></div>
                <div className="fila pdf__gris"><span>Saldo a la entrega</span><span className="tab">{pesos(p.saldo)}</span></div>
                {p.porPorcion != null && (
                  <div className="fila pdf__gris"><span>{unidadesUnico ? 'Precio por unidad' : 'Precio por porción de referencia'}</span>
                    <span className="tab">{unidadesUnico ? `$${num(p.porPorcion / 100, 2)}` : pesos(p.porPorcion)}</span></div>
                )}
              </div>
              <div className="pdf__pago">
                <div className="etiqueta">Medios de pago</div>
                <p className="pdf__dato">{falta(n.mediosPago, 'MEDIOS DE PAGO')}</p>
                <div className="pdf__sub">Alias: {falta(n.alias, 'ALIAS')} · CBU: {falta(n.cbu, 'CBU')}</div>
              </div>
            </div>

            <div className="pdf__tres">
              <div><div className="etiqueta">Validez</div><p className="pdf__texto">Este presupuesto vale {n.validezDias} días. Pasado ese plazo, los precios pueden cambiar.</p></div>
              <div><div className="etiqueta">Cancelaciones y cambios</div><p className="pdf__texto">{falta(n.politicas, 'POLÍTICA DE CANCELACIÓN')}</p></div>
              <div><div className="etiqueta">Cuidados</div><p className="pdf__texto">{falta(n.cuidados, 'CUIDADOS')}</p></div>
            </div>
          </div>

          <footer className="pdf__pie">
            <span className="pdf__gracias">Gracias por elegir {n.nombre || 'Rojas Bakery'}.</span>
            <span>Presupuesto de pedido · no válido como factura</span>
          </footer>
        </article>
      </div>
    </div>
  );
}
