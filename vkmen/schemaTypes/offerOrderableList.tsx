// schemaTypes/offerOrderableList.tsx
import React, { Component, useCallback, useEffect, useMemo, useState } from 'react';
import {
  type ConfigContext,
  DocumentStatus,
  DocumentStatusIndicator,
  getPublishedId,
  getVersionFromId,
  isDraftId,
  isPublishedId,
  isVersionId,
  Preview,
  PreviewCard,
  useClient,
  useDocumentVersionInfo,
  usePerspective,
  useSchema,
} from 'sanity';
import { type ListItem, type StructureBuilder, usePaneRouter } from 'sanity/structure';
import { type SanityClient } from '@sanity/client';
import {
  Box,
  Button,
  Card,
  Container,
  Flex,
  Spinner,
  Stack,
  Text,
   type ToastParams,
  Tooltip,
  useToast,
} from '@sanity/ui';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  DoubleChevronDownIcon,
  DoubleChevronUpIcon,
  DragHandleIcon,
  GenerateIcon,
  ResetIcon,
  SortIcon,
} from '@sanity/icons';
import { Feedback, useListeningQuery } from 'sanity-plugin-utils';
import { DragDropContext, Draggable, Droppable, type DropResult } from '@hello-pangea/dnd';
import { LexoRank } from 'lexorank';

const ORDER_FIELD_NAME = 'offerOrderRank';
const FALLBACK_ORDER_FIELD_NAME = 'orderRank';
const API_VERSION = 'v2025-06-27';

export interface OfferOrderableDoc {
  _id: string;
  _type: string;
  offerOrderRank?: string;
  orderRank?: string;
  hasPublished?: boolean;
}

function getEffectiveRank(doc?: OfferOrderableDoc | null): string {
  if (!doc) return '';
  return doc.offerOrderRank || doc.orderRank || '';
}

function tryParseLexoRank(value?: string | null): LexoRank | null {
  if (!value || typeof value !== 'string') return null;
  try {
    return LexoRank.parse(value);
  } catch {
    return null;
  }
}

function lexicographicalSort(a: OfferOrderableDoc, b: OfferOrderableDoc): number {
  const rankA = getEffectiveRank(a);
  const rankB = getEffectiveRank(b);
  if (!rankA && !rankB) return 0;
  if (!rankA) return 1;
  if (!rankB) return -1;
  return rankA < rankB ? -1 : rankA > rankB ? 1 : 0;
}

function buildDocPatches(
  doc: OfferOrderableDoc,
  rankValue: string
): Array<[string, { set: Record<string, string> }]> {
  const patches: Array<[string, { set: Record<string, string> }]> = [
    [doc._id, { set: { [ORDER_FIELD_NAME]: rankValue } }],
  ];
  if (doc._id.startsWith('drafts.') && doc.hasPublished) {
    patches.push([
      doc._id.replace(/^drafts\./, ''),
      { set: { [ORDER_FIELD_NAME]: rankValue } },
    ]);
  }
  return patches;
}

function computeReorderResult(
  entities: OfferOrderableDoc[],
  startIndex: number,
  endIndex: number
): {
  newOrder: OfferOrderableDoc[];
  patches: Array<[string, { set: Record<string, string> }]>;
  message: string;
} {
  const reordered = [...entities];
  const [movedItem] = reordered.splice(startIndex, 1);
  if (!movedItem) {
    return { newOrder: entities, patches: [], message: '' };
  }
  reordered.splice(endIndex, 0, movedItem);

  const isMovingUp = startIndex > endIndex;
  const message = `Movido ${isMovingUp ? 'hacia arriba' : 'hacia abajo'} de la posición #${startIndex + 1} a la #${endIndex + 1}`;

  // Verificar si todos los demás elementos tienen LexoRanks válidos y estrictamente crecientes
  let canUseSingleBetween = true;
  let lastParsed: LexoRank | null = null;

  for (let i = 0; i < reordered.length; i++) {
    if (i === endIndex) continue;
    const parsed = tryParseLexoRank(getEffectiveRank(reordered[i]));
    if (!parsed) {
      canUseSingleBetween = false;
      break;
    }
    if (lastParsed && lastParsed.compareTo(parsed) >= 0) {
      canUseSingleBetween = false;
      break;
    }
    lastParsed = parsed;
  }

  if (canUseSingleBetween) {
    const prevDoc = endIndex > 0 ? reordered[endIndex - 1] : null;
    const nextDoc = endIndex < reordered.length - 1 ? reordered[endIndex + 1] : null;

    const prevRank = prevDoc ? tryParseLexoRank(getEffectiveRank(prevDoc)) : LexoRank.min();
    const nextRank = nextDoc ? tryParseLexoRank(getEffectiveRank(nextDoc)) : LexoRank.max();

    if (prevRank && nextRank && prevRank.compareTo(nextRank) < 0) {
      const betweenStr = prevRank.between(nextRank).toString();
      const updatedMoved: OfferOrderableDoc = {
        ...movedItem,
        [ORDER_FIELD_NAME]: betweenStr,
      };
      reordered[endIndex] = updatedMoved;

      return {
        newOrder: reordered,
        patches: buildDocPatches(updatedMoved, betweenStr),
        message,
      };
    }
  }

  // Fallback autocurativo: si hay rangos duplicados o vacíos, asignamos LexoRanks limpios a toda la lista
  let currentRank = LexoRank.min();
  const allPatches: Array<[string, { set: Record<string, string> }]> = [];
  const normalizedOrder = reordered.map((doc) => {
    currentRank = currentRank.genNext().genNext();
    const rankStr = currentRank.toString();
    const updatedDoc: OfferOrderableDoc = {
      ...doc,
      [ORDER_FIELD_NAME]: rankStr,
    };
    allPatches.push(...buildDocPatches(updatedDoc, rankStr));
    return updatedDoc;
  });

  return {
    newOrder: normalizedOrder,
    patches: allPatches,
    message,
  };
}

function useSanityClientWithPerspective() {
  const { perspectiveStack } = usePerspective();
  const client = useClient({ apiVersion: API_VERSION });
  return useMemo(
    () => client.withConfig({ perspective: perspectiveStack }),
    [client, perspectiveStack]
  );
}

const isVersionForCurrentPerspective = (
  document: OfferOrderableDoc,
  perspectiveName: string | undefined,
  publishedId: string
) =>
  Boolean(
    document._id &&
      isVersionId(document._id) &&
      getVersionFromId(document._id) === perspectiveName &&
      getPublishedId(document._id) === publishedId
  );

function getFilteredDedupedDocs(
  documents: OfferOrderableDoc[],
  perspectiveName?: string
): OfferOrderableDoc[] {
  const flatDocuments = documents.flat();
  const dedupedDocuments: OfferOrderableDoc[] = [];

  for (const cur of flatDocuments) {
    if (!cur._id) continue;

    if (isVersionId(cur._id)) {
      const isCorrectVersion = getVersionFromId(cur._id) === perspectiveName;
      if (
        perspectiveName &&
        perspectiveName !== 'drafts' &&
        perspectiveName !== 'published' &&
        isCorrectVersion
      ) {
        dedupedDocuments.push(cur);
      }
      continue;
    }

    if (perspectiveName === 'published') {
      if (isPublishedId(cur._id)) {
        dedupedDocuments.push(cur);
      }
      continue;
    }

    if (!isDraftId(cur._id)) {
      const publishedId = getPublishedId(cur._id);
      const hasMatchingVersion =
        perspectiveName && perspectiveName !== 'drafts' && perspectiveName !== 'published'
          ? flatDocuments.some((doc) =>
              isVersionForCurrentPerspective(doc, perspectiveName, publishedId)
            )
          : false;
      const hasDraft = flatDocuments.some((doc) => doc._id === `drafts.${cur._id}`);
      const hasDuplicatePublished = flatDocuments.some(
        (doc) => doc !== cur && doc._id === cur._id
      );

      if (!hasMatchingVersion && !hasDraft && !hasDuplicatePublished) {
        dedupedDocuments.push(cur);
      }
      continue;
    }

    if (perspectiveName && perspectiveName !== 'drafts' && perspectiveName !== 'published') {
      const baseId = getPublishedId(cur._id);
      if (
        flatDocuments.some((doc) => isVersionForCurrentPerspective(doc, perspectiveName, baseId))
      ) {
        continue;
      }
    }

    cur.hasPublished = flatDocuments.some((doc) => doc._id === cur._id.replace(/^drafts\./, ''));
    dedupedDocuments.push(cur);
  }

  return dedupedDocuments.sort(lexicographicalSort);
}

function getDocumentQuery({
  type,
  filter,
  params = {},
  currentVersion,
}: {
  type: string;
  filter?: string;
  params?: Record<string, unknown>;
  currentVersion?: string;
}) {
  let perspectiveFilter: string | null = null;
  if (currentVersion === 'published') {
    perspectiveFilter = '!(_id in path("drafts.**")) && !(_id in path("versions.**"))';
  } else if (currentVersion === 'drafts') {
    perspectiveFilter =
      '(_id in path("drafts.**") || (!(_id in path("drafts.**")) && !(_id in path("versions.**"))))';
  } else {
    perspectiveFilter =
      '(sanity::partOfRelease($currentVersion) || (!(_id in path("drafts.**")) && !(_id in path("versions.**"))) || (_id in path("drafts.**")))';
  }

  const querySelect = `*[_type == $type ${perspectiveFilter ? `&& ${perspectiveFilter}` : ''}${filter ? `&& (${filter})` : ''}]`;
  const queryOrder = `|order(coalesce(@[$order], @[$fallbackOrder], "") asc)`;
  const queryFields = `{_id, _type, ${ORDER_FIELD_NAME}, ${FALLBACK_ORDER_FIELD_NAME}}`;
  const query = `${querySelect}${queryOrder}${queryFields}`;
  const queryParams: Record<string, unknown> = {
    ...params,
    type,
    order: ORDER_FIELD_NAME,
    fallbackOrder: FALLBACK_ORDER_FIELD_NAME,
    ...(currentVersion ? { currentVersion } : {}),
  };

  return { query, queryParams };
}

function OfferDocumentRow({
  doc,
  index,
  isFirst,
  isLast,
  onMove,
}: {
  doc: OfferOrderableDoc;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  onMove: (fromIndex: number, toIndex: number) => void;
}) {
  const schema = useSchema();
  const router = usePaneRouter();
  const versionsInfo = useDocumentVersionInfo(doc._id);
  const { ChildLink, groupIndex, routerPanesState } = router;

  const currentDoc = routerPanesState[groupIndex + 1]?.[0]?.id || false;
  const pressed =
    currentDoc === doc._id || currentDoc === doc._id.replace(/^drafts\./, '');
  const selected = Boolean(pressed && routerPanesState.length === groupIndex + 2);

  const schemaType = useMemo(() => schema.get(doc._type), [schema, doc._type]);

  const Link = useMemo(
    () =>
      function ChildLinkWrapper(linkProps: Record<string, unknown>) {
        return <ChildLink {...linkProps} childId={doc._id} />;
      },
    [ChildLink, doc._id]
  );

  if (!schemaType) return null;

  const tooltipContent = (
    <DocumentStatus
      draft={versionsInfo.draft}
      published={versionsInfo.published}
      versions={versionsInfo.versions}
    />
  );

  return (
    <Flex align="center" gap={1}>
      {/* Manija de Drag & Drop + Posición */}
      <Flex
        align="center"
        gap={1}
        paddingLeft={2}
        paddingRight={1}
        style={{ flexShrink: 0, cursor: 'grab' }}
      >
        <Text size={2} muted>
          <DragHandleIcon />
        </Text>
        <Box
          style={{
            minWidth: '24px',
            textAlign: 'center',
            fontSize: '11px',
            fontWeight: 700,
            opacity: 0.65,
          }}
        >
          #{index + 1}
        </Box>
      </Flex>

      {/* Botones rápidos para subir desde el final o mover posición por posición */}
      <Flex align="center" gap={1} style={{ flexShrink: 0 }}>
        <Tooltip
          content={
            <Box padding={2}>
              <Text size={1}>Subir al primer lugar (#1)</Text>
            </Box>
          }
          portal
          placement="top"
        >
          <Button
            padding={2}
            mode="ghost"
            tone="primary"
            disabled={isFirst}
            icon={DoubleChevronUpIcon}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onMove(index, 0);
            }}
          />
        </Tooltip>

        <Tooltip
          content={
            <Box padding={2}>
              <Text size={1}>Subir 1 posición</Text>
            </Box>
          }
          portal
          placement="top"
        >
          <Button
            padding={2}
            mode="ghost"
            disabled={isFirst}
            icon={ChevronUpIcon}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onMove(index, index - 1);
            }}
          />
        </Tooltip>

        <Tooltip
          content={
            <Box padding={2}>
              <Text size={1}>Bajar 1 posición</Text>
            </Box>
          }
          portal
          placement="top"
        >
          <Button
            padding={2}
            mode="ghost"
            disabled={isLast}
            icon={ChevronDownIcon}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onMove(index, index + 1);
            }}
          />
        </Tooltip>

        <Tooltip
          content={
            <Box padding={2}>
              <Text size={1}>Enviar al final</Text>
            </Box>
          }
          portal
          placement="top"
        >
          <Button
            padding={2}
            mode="ghost"
            disabled={isLast}
            icon={DoubleChevronDownIcon}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onMove(index, -1);
            }}
          />
        </Tooltip>
      </Flex>

      {/* Tarjeta clicable para abrir y editar el producto */}
      <PreviewCard
        __unstable_focusRing
        as={Link as any}
        data-as="a"
        data-ui="PaneItem"
        radius={2}
        pressed={Boolean(pressed)}
        selected={selected}
        sizing="border"
        tabIndex={-1}
        tone="inherit"
        width="100%"
        flex={1}
      >
        <Box style={{ width: '100%' }}>
          <Flex flex={1} align="center" justify="space-between" paddingRight={3}>
            <Preview layout="default" value={doc} schemaType={schemaType} />
            <Tooltip content={tooltipContent} portal placement="right">
              <Flex align="center" style={{ flexShrink: 0 }}>
                <DocumentStatusIndicator
                  draft={versionsInfo.draft}
                  published={versionsInfo.published}
                  versions={versionsInfo.versions}
                />
              </Flex>
            </Tooltip>
          </Flex>
        </Box>
      </PreviewCard>
    </Flex>
  );
}

function OfferDraggableList({
  data,
  listIsUpdating,
  setListIsUpdating,
}: {
  data: OfferOrderableDoc[];
  listIsUpdating: boolean;
  setListIsUpdating: (val: boolean) => void;
}) {
  const toast = useToast();
  const client = useSanityClientWithPerspective();
  const [orderedData, setOrderedData] = useState<OfferOrderableDoc[]>(data);
  const displayedData = listIsUpdating ? orderedData : data;
  const [updatingId, setUpdatingId] = useState<string>('');

  const transactPatches = useCallback(
    async (
      patches: Array<[string, { set: Record<string, string> }]>,
      message: string
    ) => {
      const transaction = client.transaction();
      patches.forEach(([docId, ops]) => {
        transaction.patch(docId, ops);
      });
      try {
        await transaction.commit({
          visibility: 'sync',
          tag: 'offer-orderable-list.reorder',
        });
        setUpdatingId('');
        setListIsUpdating(false);
        toast.push({
          title: 'Orden de ofertas actualizado',
          status: 'success',
          description: message,
        });
      } catch {
        setUpdatingId('');
        setListIsUpdating(false);
        toast.push({
          title: 'Error al actualizar el orden',
          status: 'error',
        });
      }
    },
    [client, setListIsUpdating, toast]
  );

  const executeMove = useCallback(
    (startIndex: number, rawEndIndex: number) => {
      const entities = displayedData;
      if (!entities.length) return;
      const endIndex = rawEndIndex < 0 ? entities.length - 1 : rawEndIndex;
      if (
        startIndex === endIndex ||
        startIndex < 0 ||
        startIndex >= entities.length ||
        endIndex < 0 ||
        endIndex >= entities.length
      ) {
        return;
      }

      const targetDoc = entities[startIndex];
      if (!targetDoc) return;

      setListIsUpdating(true);
      setUpdatingId(targetDoc._id);

      const { newOrder, patches, message } = computeReorderResult(
        entities,
        startIndex,
        endIndex
      );

      if (newOrder.length > 0) {
        setOrderedData(newOrder);
      }
      if (patches.length > 0) {
        transactPatches(patches, message);
      } else {
        setUpdatingId('');
        setListIsUpdating(false);
      }
    },
    [displayedData, setListIsUpdating, transactPatches]
  );

  const handleDragEnd = useCallback(
    (result: DropResult) => {
      const { source, destination } = result ?? {};
      if (!source || !destination || source.index === destination.index) return;
      executeMove(source.index, destination.index);
    },
    [executeMove]
  );

  return (
    <DragDropContext onDragEnd={handleDragEnd}>
      <Droppable droppableId="offerDocumentSortZone">
        {(provided) => (
          <div {...provided.droppableProps} ref={provided.innerRef}>
            {displayedData.map((item, index) => {
              const isUpdating = listIsUpdating && updatingId === item._id;
              return (
                <Draggable
                  key={`${item._id}-${getEffectiveRank(item) || index}`}
                  draggableId={item._id}
                  index={index}
                >
                  {(innerProvided, innerSnapshot) => (
                    <div
                      ref={innerProvided.innerRef}
                      {...innerProvided.draggableProps}
                      {...innerProvided.dragHandleProps}
                      style={{
                        userSelect: 'none',
                        transition: 'opacity 300ms ease-in-out',
                        opacity: isUpdating ? 0.35 : 1,
                        pointerEvents: isUpdating ? 'none' : undefined,
                        ...innerProvided.draggableProps.style,
                      }}
                    >
                      <Box paddingBottom={1}>
                        <Card
                          tone={innerSnapshot.isDragging ? 'primary' : undefined}
                          shadow={innerSnapshot.isDragging ? 2 : undefined}
                          radius={2}
                        >
                          <OfferDocumentRow
                            doc={item}
                            index={index}
                            isFirst={index === 0}
                            isLast={index === displayedData.length - 1}
                            onMove={executeMove}
                          />
                        </Card>
                      </Box>
                    </div>
                  )}
                </Draggable>
              );
            })}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  );
}

function OfferDocumentListQuery(props: {
  type: string;
  filter?: string;
  params?: Record<string, unknown>;
  currentVersion?: string;
  resetOrderTransaction?: ToastParams;
}) {
  const [listIsUpdating, setListIsUpdating] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (props.resetOrderTransaction?.title && props.resetOrderTransaction?.status) {
      toast.push(props.resetOrderTransaction);
    }
  }, [props.resetOrderTransaction, toast]);

  const { query, queryParams } = useMemo(() => getDocumentQuery(props), [props]);

  const {
    data: rawQueryData,
    loading,
    error,
  } = useListeningQuery<OfferOrderableDoc[]>(query, {
    params: queryParams as Record<string, string | number | boolean | string[]>,
    initialValue: [],
  });

  const queryData = Array.isArray(rawQueryData) ? rawQueryData : [];
  const data = useMemo(
    () => getFilteredDedupedDocs(queryData, props.currentVersion),
    [queryData, props.currentVersion]
  );

  if (loading) {
    return (
      <Flex style={{ width: '100%', height: '100%' }} align="center" justify="center">
        <Spinner />
      </Flex>
    );
  }

  if (error) {
    return (
      <Box padding={2}>
        <Feedback
          tone="critical"
          title="Error al cargar las ofertas"
          description="Por favor intenta de nuevo."
        />
      </Box>
    );
  }

  if (data.length === 0) {
    return (
      <Flex align="center" direction="column" height="fill" justify="center">
        <Container width={1}>
          <Box paddingX={4} paddingY={5}>
            <Text align="center" muted>
              No hay productos activos en esta lista de ofertas.
            </Text>
          </Box>
        </Container>
      </Flex>
    );
  }

  return (
    <Stack gap={1} style={{ overflow: 'auto', height: '100%' }}>
      <Box padding={2}>
        <Box marginBottom={2} paddingX={2} paddingY={1}>
          <Text size={1} muted>
            💡 Arrastra con el mouse o usa <strong>⇈</strong> para subir cualquier producto directo al puesto #1 en Ofertas.
          </Text>
        </Box>
        <OfferDraggableList
          data={data}
          listIsUpdating={listIsUpdating}
          setListIsUpdating={setListIsUpdating}
        />
      </Box>
    </Stack>
  );
}

async function resetOfferOrderSequence(options: {
  type: string;
  filter?: string;
  params?: Record<string, unknown>;
  client: SanityClient;
  currentVersion?: string;
}) {
  const { client, currentVersion, ...queryProps } = options;
  const { query, queryParams } = getDocumentQuery({
    ...queryProps,
    currentVersion,
  });
  const documents = await client.fetch<OfferOrderableDoc[]>(query, queryParams);
  if (!documents || documents.length === 0) return null;

  const deduped = getFilteredDedupedDocs(documents, currentVersion);
  let aLexoRank = LexoRank.min();
  const trx = client.transaction();

  deduped.forEach((doc) => {
    aLexoRank = aLexoRank.genNext().genNext();
    const rankStr = aLexoRank.toString();
    buildDocPatches(doc, rankStr).forEach(([id, ops]) => {
      trx.patch(id, ops);
    });
  });

  return trx.commit({
    visibility: 'async',
    tag: 'offer-orderable-list.reset-order',
  });
}

async function syncOfferOrderWithCatalog(options: {
  type: string;
  filter?: string;
  params?: Record<string, unknown>;
  client: SanityClient;
  currentVersion?: string;
}) {
  const { client, currentVersion, ...queryProps } = options;
  const { query, queryParams } = getDocumentQuery({
    ...queryProps,
    currentVersion,
  });
  const documents = await client.fetch<OfferOrderableDoc[]>(query, queryParams);
  if (!documents || documents.length === 0) return null;

  const deduped = getFilteredDedupedDocs(documents, currentVersion);
  const trx = client.transaction();

  deduped.forEach((doc) => {
    const fallbackRank = doc.orderRank || '';
    if (fallbackRank) {
      buildDocPatches(doc, fallbackRank).forEach(([id, ops]) => {
        trx.patch(id, ops);
      });
    }
  });

  return trx.commit({
    visibility: 'async',
    tag: 'offer-orderable-list.sync-catalog-order',
  });
}

interface OfferOrderableDocumentListProps {
  options: {
    type: string;
    client: SanityClient;
    filter?: string;
    params?: Record<string, unknown>;
    currentVersion?: string;
  };
}

interface OfferOrderableDocumentListState {
  resetOrderTransaction: ToastParams;
}

export class OfferOrderableDocumentList extends Component<
  OfferOrderableDocumentListProps,
  OfferOrderableDocumentListState
> {
  constructor(props: OfferOrderableDocumentListProps) {
    super(props);
    this.state = {
      resetOrderTransaction: {} as ToastParams,
    };
  }

  actionHandlers = {
    resetOrder: async () => {
      this.setState({
        resetOrderTransaction: {
          status: 'info',
          title: 'Reiniciando numeración de ofertas...',
          closable: true,
        },
      });
      const update = await resetOfferOrderSequence(this.props.options);
      const count = update?.results?.length;
      this.setState({
        resetOrderTransaction: {
          status: count ? 'success' : 'info',
          title: count
            ? `Orden de ofertas reiniciado (${count} documentos)`
            : 'No se pudo reiniciar el orden',
          closable: true,
        },
      });
    },
    syncWithCatalogOrder: async () => {
      this.setState({
        resetOrderTransaction: {
          status: 'info',
          title: 'Sincronizando con el orden del catálogo general...',
          closable: true,
        },
      });
      const update = await syncOfferOrderWithCatalog(this.props.options);
      const count = update?.results?.length;
      this.setState({
        resetOrderTransaction: {
          status: count ? 'success' : 'info',
          title: count
            ? 'Orden de ofertas sincronizado con el catálogo general'
            : 'No hubo cambios para sincronizar',
          closable: true,
        },
      });
    },
  };

  render() {
    const { type, filter, params, currentVersion } = this.props.options;
    if (!type) return null;
    return (
      <OfferDocumentListQuery
        type={type}
        filter={filter}
        params={params}
        currentVersion={currentVersion}
        resetOrderTransaction={this.state.resetOrderTransaction}
      />
    );
  }
}

export function offerOrderableDocumentListDeskItem(config: {
  type: string;
  id: string;
  title: string;
  icon?: React.ComponentType | (() => React.ReactNode);
  filter?: string;
  params?: Record<string, unknown>;
  context: ConfigContext;
  S: StructureBuilder;
}): ListItem {
  const { type, id, title, icon, filter, params, context, S } = config;
  const { getClient } = context;
  const maybePerspectiveStack = Reflect.get(context, 'perspectiveStack');
  const perspectiveStack =
    Array.isArray(maybePerspectiveStack) &&
    maybePerspectiveStack.every((item) => typeof item === 'string')
      ? maybePerspectiveStack
      : [];
  const client = getClient({ apiVersion: API_VERSION });
  const currentVersion = perspectiveStack[0];
  const listIcon = (icon as any) ?? SortIcon;

  return S.listItem()
    .title(title)
    .id(id)
    .icon(listIcon)
    .schemaType(type)
    .child(
      Object.assign(
        S.documentTypeList(type)
          .canHandleIntent(() => false)
          .serialize(),
        {
          __preserveInstance: true,
          key: id,
          type: 'component',
          component: OfferOrderableDocumentList,
          options: {
            type,
            filter,
            params,
            client,
            currentVersion,
          },
          menuItems: [
            S.menuItem()
              .title('Reiniciar Numeración de Ofertas')
              .icon(GenerateIcon)
              .action('resetOrder')
              .serialize(),
            S.menuItem()
              .title('Restablecer al Orden del Catálogo General')
              .icon(ResetIcon)
              .action('syncWithCatalogOrder')
              .serialize(),
          ],
        }
      )
    )
    .serialize();
}
