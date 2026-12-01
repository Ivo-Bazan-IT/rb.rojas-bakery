-- Varios productos por presupuesto y recetas base usadas por unidades.

-- Recetas por unidades: cuántas unidades de la receta usa el producto (null = la receta completa).
ALTER TABLE "ProductoReceta" ADD COLUMN "unidades" DOUBLE PRECISION;

-- Productos de cada presupuesto.
CREATE TABLE "PresupuestoProducto" (
    "id" SERIAL NOT NULL,
    "presupuestoId" INTEGER NOT NULL,
    "productoId" INTEGER,
    "productoNombre" TEXT NOT NULL DEFAULT '',
    "tipoProducto" TEXT,
    "tamano" INTEGER,
    "forrado" TEXT,
    "cantidad" INTEGER,
    "ajusteTrabajoMin" INTEGER NOT NULL DEFAULT 0,
    "ajusteHornoMin" INTEGER NOT NULL DEFAULT 0,
    "precio" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "porPorcion" DOUBLE PRECISION,
    "porcionesMin" INTEGER,
    "porcionesMax" INTEGER,
    "orden" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PresupuestoProducto_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "PresupuestoProducto" ADD CONSTRAINT "PresupuestoProducto_presupuestoId_fkey" FOREIGN KEY ("presupuestoId") REFERENCES "Presupuesto"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PresupuestoProducto" ADD CONSTRAINT "PresupuestoProducto_productoId_fkey" FOREIGN KEY ("productoId") REFERENCES "Producto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Cada presupuesto que ya tenía producto pasa a tener un producto en la lista, con sus mismos montos.
INSERT INTO "PresupuestoProducto" (
    "presupuestoId", "productoId", "productoNombre", "tipoProducto", "tamano", "forrado", "cantidad",
    "ajusteTrabajoMin", "ajusteHornoMin", "precio", "porPorcion", "porcionesMin", "porcionesMax", "orden"
)
SELECT "id", "productoId", "productoNombre", "tipoProducto", "tamano", "forrado", "cantidad",
       "ajusteTrabajoMin", "ajusteHornoMin", "precioProducto", "porPorcion", "porcionesMin", "porcionesMax", 0
FROM "Presupuesto"
WHERE "productoId" IS NOT NULL OR "productoNombre" <> '';

-- Los ingredientes extra del presupuesto pasan a ser del producto al que se sumaban.
ALTER TABLE "PresupuestoInsumo" ADD COLUMN "itemId" INTEGER;
UPDATE "PresupuestoInsumo" AS pi SET "itemId" = pp."id"
FROM "PresupuestoProducto" AS pp WHERE pp."presupuestoId" = pi."presupuestoId";
-- Sin producto no se usaban en ningún cálculo.
DELETE FROM "PresupuestoInsumo" WHERE "itemId" IS NULL;

DROP INDEX "PresupuestoInsumo_presupuestoId_insumoId_key";
CREATE UNIQUE INDEX "PresupuestoInsumo_itemId_insumoId_key" ON "PresupuestoInsumo"("itemId", "insumoId");
ALTER TABLE "PresupuestoInsumo" ADD CONSTRAINT "PresupuestoInsumo_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "PresupuestoProducto"("id") ON DELETE CASCADE ON UPDATE CASCADE;
