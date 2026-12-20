import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2, Plus, Sliders, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicSong } from '@/lib/subsonic/types';
import {
  useCreateSmartPlaylistMutation,
  usePreviewSmartPlaylistMutation,
  useUpdateSmartPlaylistMutation,
  type SmartPlaylist,
  type SmartPlaylistInput,
  type SmartRule,
  type SmartRuleField,
  type SmartRuleOp,
} from '@/lib/api/features';
import { cn, formatAudioSpecs } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

type FieldKind = 'text' | 'number' | 'date' | 'boolean';

interface FieldOption {
  value: SmartRuleField;
  label: string;
  kind: FieldKind;
  placeholder?: string;
}

interface OpOption {
  value: SmartRuleOp;
  label: string;
  shortLabel?: string;
}

const MAX_RULES = 20;
const MAX_NAME_CHARS = 120;
const MAX_COMMENT_CHARS = 500;
const MIN_LIMIT = 1;
const MAX_LIMIT = 2000;
const PREVIEW_DEBOUNCE_MS = 350;
const PREVIEW_SAMPLE_DISPLAY = 5;

const NEVER_PLAYED_FIELD = 'neverPlayed' as SmartRuleField;

const FIELD_OPTIONS: FieldOption[] = [
  { value: 'title', label: 'Title', kind: 'text', placeholder: 'e.g. Midnight' },
  { value: 'artist', label: 'Artist', kind: 'text', placeholder: 'e.g. Daft Punk' },
  { value: 'albumArtist', label: 'Album Artist', kind: 'text', placeholder: 'e.g. Various Artists' },
  { value: 'album', label: 'Album', kind: 'text', placeholder: 'e.g. Discovery' },
  { value: 'genre', label: 'Genre', kind: 'text', placeholder: 'e.g. Synthwave' },
  { value: 'suffix', label: 'File Format', kind: 'text', placeholder: 'e.g. flac' },
  { value: 'year', label: 'Year', kind: 'number', placeholder: 'e.g. 2020' },
  { value: 'rating', label: 'Rating (1–5)', kind: 'number', placeholder: 'e.g. 4' },
  { value: 'playCount', label: 'Play Count', kind: 'number', placeholder: 'e.g. 10' },
  { value: 'bitRate', label: 'Bitrate (kbps)', kind: 'number', placeholder: 'e.g. 320' },
  { value: 'duration', label: 'Duration (sec)', kind: 'number', placeholder: 'e.g. 180' },
  { value: 'bpm', label: 'BPM', kind: 'number', placeholder: 'e.g. 120' },
  { value: 'dateAdded', label: 'Date Added (days)', kind: 'date', placeholder: 'e.g. 30' },
  { value: 'lastPlayed', label: 'Last Played (days)', kind: 'date', placeholder: 'e.g. 14' },
  { value: 'starred', label: 'Starred', kind: 'boolean' },
  { value: NEVER_PLAYED_FIELD, label: 'Never Played', kind: 'boolean' },
];

const OPS_BY_KIND: Record<FieldKind, OpOption[]> = {
  text: [
    { value: 'contains', label: 'contains' },
    { value: 'notContains', label: 'does not contain' },
    { value: 'is', label: 'is' },
    { value: 'isNot', label: 'is not' },
    { value: 'startsWith', label: 'starts with' },
    { value: 'endsWith', label: 'ends with' },
    { value: 'isTrue', label: 'has value' },
    { value: 'isFalse', label: 'is empty' },
  ],
  number: [
    { value: 'is', label: 'equals (=)', shortLabel: '=' },
    { value: 'isNot', label: 'not equals (≠)', shortLabel: '≠' },
    { value: 'gt', label: 'greater than (>)', shortLabel: '>' },
    { value: 'gte', label: 'at least (≥)', shortLabel: '≥' },
    { value: 'lt', label: 'less than (<)', shortLabel: '<' },
    { value: 'lte', label: 'at most (≤)', shortLabel: '≤' },
    { value: 'isTrue', label: 'is set (> 0)' },
    { value: 'isFalse', label: 'is unset / 0' },
  ],
  date: [
    { value: 'inTheLast', label: 'in the last (days)', shortLabel: 'in last' },
    { value: 'notInTheLast', label: 'not in the last (days)', shortLabel: 'not in last' },
    { value: 'lte', label: 'at most (days ago)', shortLabel: '≤' },
    { value: 'lt', label: 'less than (days ago)', shortLabel: '<' },
    { value: 'gte', label: 'at least (days ago)', shortLabel: '≥' },
    { value: 'gt', label: 'more than (days ago)', shortLabel: '>' },
    { value: 'isTrue', label: 'is set' },
    { value: 'isFalse', label: 'never / unset' },
  ],
  boolean: [
    { value: 'isTrue', label: 'is true' },
    { value: 'isFalse', label: 'is false' },
  ],
};

const DEFAULT_OP_BY_KIND: Record<FieldKind, SmartRuleOp> = {
  text: 'contains',
  number: 'gte',
  date: 'inTheLast',
  boolean: 'isTrue',
};

export const SMART_FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  artist: 'Artist',
  albumArtist: 'Album Artist',
  album: 'Album',
  genre: 'Genre',
  suffix: 'Format',
  year: 'Year',
  rating: 'Rating',
  userRating: 'Rating',
  playCount: 'Play Count',
  bitRate: 'Bitrate',
  duration: 'Duration',
  bpm: 'BPM',
  dateAdded: 'Date Added',
  dateAddedDays: 'Date Added',
  lastPlayed: 'Last Played',
  lastPlayedDays: 'Last Played',
  starred: 'Starred',
  neverPlayed: 'Never Played',
};

const OP_DISPLAY_LABELS: Record<string, string> = {
  contains: 'contains',
  notContains: 'excludes',
  is: '=',
  isNot: '≠',
  equals: '=',
  notEquals: '≠',
  startsWith: 'starts with',
  endsWith: 'ends with',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  between: 'between',
  inTheLast: 'within',
  notInTheLast: 'older than',
  isTrue: 'is true',
  isFalse: 'is false',
};

export const SMART_SORT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'title', label: 'Title' },
  { value: 'artist', label: 'Artist' },
  { value: 'album', label: 'Album' },
  { value: 'year', label: 'Year' },
  { value: 'rating', label: 'Rating' },
  { value: 'playCount', label: 'Play Count' },
  { value: 'bitRate', label: 'Bitrate' },
  { value: 'duration', label: 'Duration' },
  { value: 'created', label: 'Date Added' },
  { value: 'played', label: 'Last Played' },
  { value: 'random', label: 'Random' },
];

export const SMART_SORT_LABELS: Record<string, string> = Object.fromEntries(
  SMART_SORT_OPTIONS.map((opt) => [opt.value, opt.label]),
);

function getFieldMeta(field: string): FieldOption {
  const found = FIELD_OPTIONS.find((opt) => opt.value === field);
  if (found) return found;
  if (field === 'userRating') {
    return { value: 'rating', label: 'Rating (1–5)', kind: 'number', placeholder: 'e.g. 4' };
  }
  if (field === 'dateAddedDays') {
    return { value: 'dateAdded', label: 'Date Added (days)', kind: 'date', placeholder: 'e.g. 30' };
  }
  if (field === 'lastPlayedDays') {
    return { value: 'lastPlayed', label: 'Last Played (days)', kind: 'date', placeholder: 'e.g. 14' };
  }
  return FIELD_OPTIONS[0];
}

export function isSmartRuleValueHidden(field: string, op: string): boolean {
  return op === 'isTrue' || op === 'isFalse' || field === 'neverPlayed';
}

export function formatSmartRuleSummary(rule: SmartRule): string {
  const fieldLabel = SMART_FIELD_LABELS[rule.field] ?? rule.field;
  const opStr = String(rule.op);

  if (String(rule.field) === 'neverPlayed') {
    return opStr === 'isFalse' ? 'Has Been Played' : 'Never Played';
  }
  if (String(rule.field) === 'starred') {
    return opStr === 'isFalse' ? 'Not Starred' : 'Starred';
  }
  if (opStr === 'isTrue') return `${fieldLabel} is set`;
  if (opStr === 'isFalse') return `${fieldLabel} is empty`;

  const opLabel = OP_DISPLAY_LABELS[opStr] ?? opStr;
  const rawValue = Array.isArray(rule.value)
    ? `${rule.value[0]}–${rule.value[1]}`
    : rule.value === null || rule.value === undefined
      ? ''
      : String(rule.value).trim();

  if (!rawValue) return `${fieldLabel} ${opLabel}`;

  const isDaysField =
    rule.field === 'dateAdded' ||
    rule.field === 'lastPlayed' ||
    String(rule.field) === 'dateAddedDays' ||
    String(rule.field) === 'lastPlayedDays';

  if (isDaysField) {
    return `${fieldLabel} ${opLabel} ${rawValue}d`;
  }
  if (rule.field === 'bitRate') {
    return `${fieldLabel} ${opLabel} ${rawValue} kbps`;
  }
  if (rule.field === 'duration') {
    return `${fieldLabel} ${opLabel} ${rawValue}s`;
  }
  return `${fieldLabel} ${opLabel} ${rawValue}`;
}

interface DraftRule {
  clientId: string;
  field: SmartRuleField;
  op: SmartRuleOp;
  value: string;
}

function serializeRuleValue(value: SmartRule['value']): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join('-');
  return String(value);
}

function getOpsForField(field: SmartRuleField, currentOp: SmartRuleOp): OpOption[] {
  const baseOps = OPS_BY_KIND[getFieldMeta(field).kind];
  if (baseOps.some((opt) => opt.value === currentOp)) return baseOps;
  return [
    { value: currentOp, label: OP_DISPLAY_LABELS[String(currentOp)] ?? String(currentOp) },
    ...baseOps,
  ];
}

function validateNumericRules(rules: DraftRule[]): string | null {
  for (const rule of rules) {
    if (isSmartRuleValueHidden(rule.field, rule.op)) continue;
    const trimmed = rule.value.trim();
    if (!trimmed) continue;
    const kind = getFieldMeta(rule.field).kind;
    if ((kind === 'number' || kind === 'date') && !Number.isFinite(Number(trimmed))) {
      return `"${trimmed}" is not a valid number for ${SMART_FIELD_LABELS[rule.field] ?? rule.field}.`;
    }
  }
  return null;
}

function parseLimit(raw: string): { value: number | undefined; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: undefined, error: null };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < MIN_LIMIT || parsed > MAX_LIMIT) {
    return {
      value: undefined,
      error: `Limit must be a whole number between ${MIN_LIMIT} and ${MAX_LIMIT}.`,
    };
  }
  return { value: parsed, error: null };
}

function toRulePayload(rules: DraftRule[]): SmartRule[] {
  return rules.map((r) => ({
    field: r.field,
    op: r.op,
    value: isSmartRuleValueHidden(r.field, r.op) ? '' : r.value.trim(),
  }));
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export interface SmartPlaylistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  playlist?: SmartPlaylist | null;
  onSaved?: (playlist: SmartPlaylist) => void;
}

export function SmartPlaylistDialog({
  open,
  onOpenChange,
  playlist,
  onSaved,
}: SmartPlaylistDialogProps) {
  const isEditing = Boolean(playlist);
  const createMutation = useCreateSmartPlaylistMutation();
  const updateMutation = useUpdateSmartPlaylistMutation();
  const previewMutation = usePreviewSmartPlaylistMutation();

  const previewMutateRef = useRef(previewMutation.mutateAsync);
  previewMutateRef.current = previewMutation.mutateAsync;

  const nextIdRef = useRef(1);
  const previewSeqRef = useRef(0);

  const makeRule = (rule?: SmartRule): DraftRule => {
    const clientId = `rule-${nextIdRef.current++}`;
    if (!rule) {
      return { clientId, field: 'genre', op: 'contains', value: '' };
    }
    return {
      clientId,
      field: rule.field,
      op: rule.op,
      value: isSmartRuleValueHidden(rule.field, rule.op) ? '' : serializeRuleValue(rule.value),
    };
  };

  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  const [matchMode, setMatchMode] = useState<'all' | 'any'>('all');
  const [rules, setRules] = useState<DraftRule[]>([]);
  const [sortBy, setSortBy] = useState('title');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [limitText, setLimitText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewSongs, setPreviewSongs] = useState<SubsonicSong[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setPreviewError(null);
    setPreviewCount(null);
    setPreviewSongs([]);
    previewSeqRef.current += 1;

    if (playlist) {
      setName(playlist.name);
      setComment(playlist.comment ?? '');
      setMatchMode(playlist.matchMode === 'any' ? 'any' : 'all');
      setRules(playlist.rules.map((r) => makeRule(r)));
      setSortBy(playlist.sortBy || 'title');
      setSortDir(playlist.sortDir === 'desc' ? 'desc' : 'asc');
      setLimitText(playlist.limit !== undefined && playlist.limit !== null ? String(playlist.limit) : '');
    } else {
      setName('');
      setComment('');
      setMatchMode('all');
      setRules([makeRule()]);
      setSortBy('title');
      setSortDir('asc');
      setLimitText('');
    }
    // Reset only when modal opens or switches target playlist
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, playlist]);

  const ruleValidationError = useMemo(() => validateNumericRules(rules), [rules]);
  const limitState = useMemo(() => parseLimit(limitText), [limitText]);

  const previewPayload = useMemo(() => {
    return {
      matchMode,
      rules: toRulePayload(rules),
      sortBy,
      sortDir,
      limit: limitState.value,
    };
  }, [matchMode, rules, sortBy, sortDir, limitState.value]);

  const previewKey = useMemo(() => JSON.stringify(previewPayload), [previewPayload]);

  useEffect(() => {
    if (!open) return;
    if (ruleValidationError || limitState.error) {
      setPreviewLoading(false);
      setPreviewError(ruleValidationError ?? limitState.error);
      return;
    }

    setPreviewError(null);
    setPreviewLoading(true);
    const seq = ++previewSeqRef.current;

    const timer = window.setTimeout(async () => {
      try {
        const res = await previewMutateRef.current(previewPayload);
        if (previewSeqRef.current !== seq) return;
        const matchedSongs = Array.isArray(res?.songs) ? res.songs : [];
        const matchedTotal = typeof res?.total === 'number' ? res.total : matchedSongs.length;
        setPreviewCount(matchedTotal);
        setPreviewSongs(matchedSongs.slice(0, PREVIEW_SAMPLE_DISPLAY));
        setPreviewError(null);
      } catch (err) {
        if (previewSeqRef.current !== seq) return;
        setPreviewError(extractErrorMessage(err, 'Unable to load preview.'));
      } finally {
        if (previewSeqRef.current === seq) {
          setPreviewLoading(false);
        }
      }
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
    // previewKey captures the exact serialized previewPayload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, previewKey, ruleValidationError, limitState.error]);

  const isSaving = createMutation.isPending || updateMutation.isPending;

  const handleFieldChange = (clientId: string, nextField: SmartRuleField) => {
    const nextKind = getFieldMeta(nextField).kind;
    setRules((prev) =>
      prev.map((rule) => {
        if (rule.clientId !== clientId) return rule;
        const prevKind = getFieldMeta(rule.field).kind;
        const validOps = OPS_BY_KIND[nextKind];
        const nextOp = validOps.some((opt) => opt.value === rule.op)
          ? rule.op
          : DEFAULT_OP_BY_KIND[nextKind];
        const clearValue =
          isSmartRuleValueHidden(nextField, nextOp) || prevKind !== nextKind;
        return {
          ...rule,
          field: nextField,
          op: nextOp,
          value: clearValue ? '' : rule.value,
        };
      }),
    );
  };

  const handleOpChange = (clientId: string, nextOp: SmartRuleOp) => {
    setRules((prev) =>
      prev.map((rule) => {
        if (rule.clientId !== clientId) return rule;
        return {
          ...rule,
          op: nextOp,
          value: isSmartRuleValueHidden(rule.field, nextOp) ? '' : rule.value,
        };
      }),
    );
  };

  const handleValueChange = (clientId: string, nextValue: string) => {
    setRules((prev) =>
      prev.map((rule) => (rule.clientId === clientId ? { ...rule, value: nextValue } : rule)),
    );
  };

  const handleAddRule = () => {
    if (rules.length >= MAX_RULES) return;
    setRules((prev) => [...prev, makeRule()]);
  };

  const handleRemoveRule = (clientId: string) => {
    setRules((prev) => prev.filter((rule) => rule.clientId !== clientId));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Playlist name is required.');
      return;
    }
    if (trimmedName.length > MAX_NAME_CHARS) {
      setFormError(`Playlist name must be ${MAX_NAME_CHARS} characters or fewer.`);
      return;
    }
    const trimmedComment = comment.trim();
    if (trimmedComment.length > MAX_COMMENT_CHARS) {
      setFormError(`Comment must be ${MAX_COMMENT_CHARS} characters or fewer.`);
      return;
    }
    if (ruleValidationError) {
      setFormError(ruleValidationError);
      return;
    }
    if (limitState.error) {
      setFormError(limitState.error);
      return;
    }

    setFormError(null);
    const payload: SmartPlaylistInput = {
      name: trimmedName,
      comment: trimmedComment || undefined,
      matchMode,
      rules: toRulePayload(rules),
      sortBy,
      sortDir,
      limit: limitState.value,
    };

    try {
      const saved = playlist
        ? await updateMutation.mutateAsync({ id: playlist.id, ...payload })
        : await createMutation.mutateAsync(payload);
      toast.success(playlist ? 'Smart playlist updated' : 'Smart playlist created');
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      const message = extractErrorMessage(
        err,
        playlist ? 'Failed to update smart playlist.' : 'Failed to create smart playlist.',
      );
      setFormError(message);
      toast.error(message);
    }
  };

  const isRandomSort = sortBy === 'random';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && isSaving) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-2xl gap-4 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sliders className="size-4 text-brand shrink-0" />
            <span>{isEditing ? 'Edit Smart Playlist' : 'New Smart Playlist'}</span>
          </DialogTitle>
          <DialogDescription>
            Automatically collect tracks matching your rules. Updates live as your library changes.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <ScrollArea className="max-h-[60vh] pr-3">
            <div className="space-y-5 pb-1">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="smart-playlist-name">Name</FieldLabel>
                  <Input
                    id="smart-playlist-name"
                    placeholder="e.g. High-Bitrate Late Night Mix"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={MAX_NAME_CHARS}
                    autoFocus
                    disabled={isSaving}
                  />
                </Field>
                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="smart-playlist-comment">Comment (optional)</FieldLabel>
                  <Textarea
                    id="smart-playlist-comment"
                    placeholder="Optional description of what belongs in this playlist..."
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    maxLength={MAX_COMMENT_CHARS}
                    rows={2}
                    disabled={isSaving}
                  />
                </Field>
              </div>

              <div className="space-y-3 rounded-lg border border-border bg-card/50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-foreground">Match Mode</span>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      size="sm"
                      spacing={0}
                      value={matchMode}
                      onValueChange={(next) => {
                        if (next === 'all' || next === 'any') setMatchMode(next);
                      }}
                      disabled={isSaving}
                      aria-label="Rule match mode"
                    >
                      <ToggleGroupItem value="all" className="text-xs">
                        All rules
                      </ToggleGroupItem>
                      <ToggleGroupItem value="any" className="text-xs">
                        Any rule
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleAddRule}
                    disabled={isSaving || rules.length >= MAX_RULES}
                  >
                    <Plus className="size-3.5" /> Add Rule
                  </Button>
                </div>

                {rules.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border bg-background/60 px-3 py-3 text-center text-xs text-muted-foreground">
                    No rules added — matches all tracks in your library.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {rules.map((rule, idx) => {
                      const meta = getFieldMeta(rule.field);
                      const ops = getOpsForField(rule.field, rule.op);
                      const hideValue = isSmartRuleValueHidden(rule.field, rule.op);
                      const isNumeric = meta.kind === 'number' || meta.kind === 'date';

                      return (
                        <div
                          key={rule.clientId}
                          className="grid grid-cols-1 gap-2 rounded-md border border-border bg-background/60 p-2 sm:grid-cols-[minmax(130px,1fr)_minmax(140px,1fr)_minmax(120px,1.2fr)_auto] sm:items-center"
                        >
                          <Select
                            value={rule.field}
                            onValueChange={(v) => handleFieldChange(rule.clientId, v as SmartRuleField)}
                            disabled={isSaving}
                          >
                            <SelectTrigger size="sm" className="w-full" aria-label={`Rule ${idx + 1} field`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {FIELD_OPTIONS.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>

                          <Select
                            value={rule.op}
                            onValueChange={(v) => handleOpChange(rule.clientId, v as SmartRuleOp)}
                            disabled={isSaving}
                          >
                            <SelectTrigger size="sm" className="w-full" aria-label={`Rule ${idx + 1} operator`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {ops.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>

                          {hideValue ? (
                            <div className="flex h-7 items-center rounded-md border border-dashed border-border bg-muted/40 px-2.5 text-[11px] text-muted-foreground">
                              No value needed
                            </div>
                          ) : (
                            <Input
                              type={isNumeric ? 'number' : 'text'}
                              step={rule.field === 'rating' ? '1' : isNumeric ? 'any' : undefined}
                              min={meta.kind === 'date' || rule.field === 'playCount' || rule.field === 'bitRate' || rule.field === 'duration' || rule.field === 'rating' ? '0' : undefined}
                              max={rule.field === 'rating' ? '5' : undefined}
                              value={rule.value}
                              onChange={(e) => handleValueChange(rule.clientId, e.target.value)}
                              placeholder={meta.placeholder ?? 'Value...'}
                              className="h-7 text-xs"
                              disabled={isSaving}
                              aria-label={`Rule ${idx + 1} value`}
                            />
                          )}

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="justify-self-end text-muted-foreground hover:text-danger"
                            onClick={() => handleRemoveRule(rule.clientId)}
                            disabled={isSaving}
                            title="Remove rule"
                            aria-label={`Remove rule ${idx + 1}`}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {rules.length >= MAX_RULES && (
                  <p className="text-[11px] text-muted-foreground">
                    Maximum of {MAX_RULES} rules reached.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="smart-playlist-sort-by">Sort By</FieldLabel>
                  <Select value={sortBy} onValueChange={setSortBy} disabled={isSaving}>
                    <SelectTrigger id="smart-playlist-sort-by" size="sm" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SMART_SORT_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field className={cn(isRandomSort && 'opacity-55')}>
                  <FieldLabel htmlFor="smart-playlist-sort-dir">Direction</FieldLabel>
                  <Select
                    value={sortDir}
                    onValueChange={(v) => setSortDir(v === 'desc' ? 'desc' : 'asc')}
                    disabled={isSaving || isRandomSort}
                  >
                    <SelectTrigger id="smart-playlist-sort-dir" size="sm" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="asc">Ascending</SelectItem>
                      <SelectItem value="desc">Descending</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>

                <Field>
                  <FieldLabel htmlFor="smart-playlist-limit">Limit (optional)</FieldLabel>
                  <Input
                    id="smart-playlist-limit"
                    type="number"
                    min={MIN_LIMIT}
                    max={MAX_LIMIT}
                    step={1}
                    placeholder="No limit"
                    value={limitText}
                    onChange={(e) => setLimitText(e.target.value)}
                    className="h-7 font-mono text-xs tabular-nums"
                    disabled={isSaving}
                  />
                </Field>
              </div>

              <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-foreground">Live Preview</span>
                    {previewCount !== null && !previewError && (
                      <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">
                        {previewCount} {previewCount === 1 ? 'track' : 'tracks'}
                      </Badge>
                    )}
                  </div>
                  {previewLoading && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <Loader2 className="size-3 animate-spin" /> Updating...
                    </span>
                  )}
                </div>

                {previewError ? (
                  <p className="flex items-center gap-1.5 text-xs text-danger">
                    <AlertCircle className="size-3.5 shrink-0" />
                    <span>{previewError}</span>
                  </p>
                ) : previewSongs.length > 0 ? (
                  <ul className="space-y-1">
                    {previewSongs.map((song) => (
                      <li
                        key={song.id}
                        className="flex items-center justify-between gap-3 rounded-md bg-background/60 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-foreground">
                            {song.title}
                          </span>
                          {song.artist && (
                            <span className="block truncate text-[11px] text-muted-foreground">
                              {song.artist}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                          {formatAudioSpecs(song)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : previewCount === 0 && !previewLoading ? (
                  <p className="text-xs text-muted-foreground">
                    No tracks match these rules yet. Try loosening a filter.
                  </p>
                ) : !previewLoading ? (
                  <p className="text-xs text-muted-foreground">
                    Adjust rules to preview matching tracks.
                  </p>
                ) : null}
              </div>

              {formError && (
                <p role="alert" className="flex items-center gap-1.5 text-xs text-danger">
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>{formError}</span>
                </p>
              )}
            </div>
          </ScrollArea>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!name.trim() || isSaving}
              className="bg-brand text-brand-foreground hover:bg-brand/90"
            >
              {isSaving && <Loader2 className="size-3.5 animate-spin" />}
              {isEditing ? 'Save Changes' : 'Create Smart Playlist'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
