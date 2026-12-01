// sanity.config.ts
import { defineConfig } from 'sanity';
import { structureTool } from 'sanity/structure';
import { schemaTypes } from './schemaTypes';
import { colorInput } from '@sanity/color-input';
import { media } from 'sanity-plugin-media';
import { structure } from '../vkmen/schemaTypes/structure'; 
import { orderableDocumentListDeskItem } from '@sanity/orderable-document-list';
import { offerOrderableDocumentListDeskItem } from './schemaTypes/offerOrderableList';

export default defineConfig({
  name: 'default',
  title: 'VKMEN Store',
  projectId: 'jxemj9hs',
  dataset: 'production',

  plugins: [
    structureTool({
      structure: (S, context) => {
        return S.list()
          .title('Contenido')
          .items([
            // 1. Catálogo general ordenable con Drag & Drop
            orderableDocumentListDeskItem({
              type: 'product',
              title: 'Catálogo Ordenable (Drag & Drop)',
              icon: () => '📦',
              S,
              context,
              params: { slug: 'orderRank' }
            }),
            // 2. Ordenamiento exclusivo para Ofertas Inmediatas y Precios de Evento
            offerOrderableDocumentListDeskItem({
              type: 'product',
              id: 'orderable-offers-immediate',
              title: 'Ofertas Inmediatas (Drag & Drop)',
              icon: () => '🔥',
              filter: 'isOnSale == true',
              S,
              context,
            }),
            offerOrderableDocumentListDeskItem({
              type: 'product',
              id: 'orderable-offers-event',
              title: 'Precios de Evento (Drag & Drop)',
              icon: () => '🏷️',
              filter: 'hasEventPrice == true',
              S,
              context,
            }),
            S.divider(),
            // 3. Gestión completa usando 'as any' para silenciar el error de TS
            S.listItem()
              .title('Gestión Completa')
              .child(structure(S, context) as any) 
          ]);
      },
    }),
    colorInput() as any,
    media()
  ],

  schema: {
    types: schemaTypes,
  },
});