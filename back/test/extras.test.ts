/* Extras por unidades: formato viejo (solo id), cantidades y repetidos. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extrasElegidos } from '../src/modules/cotizador.ts';

test('extras: el formato viejo (solo id) vale 1 unidad', () => {
  assert.deepEqual(extrasElegidos.parse([3, 5]), [{ id: 3, cantidad: 1 }, { id: 5, cantidad: 1 }]);
});

test('extras: acepta cantidades y suma los repetidos', () => {
  assert.deepEqual(extrasElegidos.parse([{ id: 3, cantidad: 4 }, 3, { id: 7, cantidad: 2 }]), [{ id: 3, cantidad: 5 }, { id: 7, cantidad: 2 }]);
  assert.deepEqual(extrasElegidos.parse(undefined), []);
});

test('extras: rechaza cantidades inválidas', () => {
  for (const cantidad of [0, -1, 1.5, 1000]) assert.equal(extrasElegidos.safeParse([{ id: 1, cantidad }]).success, false);
});
