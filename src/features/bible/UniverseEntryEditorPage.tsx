import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Info, Plus, Save, X } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type {
  ApprovalStatus,
  CanonStatus,
  ContinuityKind,
  ContinuityResolutionStatus,
  UniverseEntryCategory,
  UniverseEntryRecord,
  UniverseRecord,
} from '@/domain/schemas';
import {
  createUniverseEntry,
  generateNextUniverseEntryArchiveCode,
  getUniverseById,
  getUniverseEntryById,
  listAllUniverseEntriesForCodeGen,
  listUniverseEntrySubtypes,
  listUniverseEntryTags,
  updateUniverseEntry,
  validateUniverseEntryDraft,
  type UniverseEntryFormInput,
} from '@/storage/universeService';
import {
  APPROVAL_STATUS_META,
  APPROVAL_STATUS_ORDER,
  CANON_STATUS_META,
  CANON_STATUS_ORDER,
  CONTINUITY_KIND_META,
  CONTINUITY_KIND_ORDER,
  ENTRY_CATEGORY_META,
  ENTRY_CATEGORY_ORDER,
  isValidEntryCategory,
  RESOLUTION_STATUS_META,
  RESOLUTION_STATUS_ORDER,
} from './universeEntryMeta';

function makeEmptyForm(
  universeId: string,
  category: UniverseEntryCategory,
): UniverseEntryFormInput {
  return {
    universeId,
    archiveCode: '',
    title: '',
    category,
    subtype: '',
    summary: '',
    details: '',
    canonStatus: 'provisional',
    approvalStatus: 'draft',
    eraOrDate: '',
    chronologySortKey: null,
    parentEntryId: null,
    limitations: '',
    objectives: '',
    continuityKind: null,
    resolutionStatus: null,
    decisionReason: '',
    supersededByEntryId: null,
    tags: [],
  };
}

function entryToForm(entry: UniverseEntryRecord): UniverseEntryFormInput {
  return {
    universeId: entry.universeId,
    archiveCode: entry.archiveCode,
    title: entry.title,
    category: entry.category,
    subtype: entry.subtype,
    summary: entry.summary,
    details: entry.details,
    canonStatus: entry.canonStatus,
    approvalStatus: entry.approvalStatus,
    eraOrDate: entry.eraOrDate,
    chronologySortKey: entry.chronologySortKey,
    parentEntryId: entry.parentEntryId,
    limitations: entry.limitations,
    objectives: entry.objectives,
    continuityKind: entry.continuityKind,
    resolutionStatus: entry.resolutionStatus,
    decisionReason: entry.decisionReason,
    supersededByEntryId: entry.supersededByEntryId,
    tags: [...entry.tags],
  };
}

function formsEqual(a: UniverseEntryFormInput, b: UniverseEntryFormInput): boolean {
  return (
    a.universeId === b.universeId &&
    a.archiveCode === b.archiveCode &&
    a.title === b.title &&
    a.category === b.category &&
    a.subtype === b.subtype &&
    a.summary === b.summary &&
    a.details === b.details &&
    a.canonStatus === b.canonStatus &&
    a.approvalStatus === b.approvalStatus &&
    a.eraOrDate === b.eraOrDate &&
    a.chronologySortKey === b.chronologySortKey &&
    a.parentEntryId === b.parentEntryId &&
    a.limitations === b.limitations &&
    a.objectives === b.objectives &&
    a.continuityKind === b.continuityKind &&
    a.resolutionStatus === b.resolutionStatus &&
    a.decisionReason === b.decisionReason &&
    a.supersededByEntryId === b.supersededByEntryId &&
    a.tags.length === b.tags.length &&
    a.tags.every((t, idx) => t === b.tags[idx])
  );
}

interface UniverseEntryEditorPageProps {
  mode: 'create' | 'edit';
}

export function UniverseEntryEditorPage({ mode }: UniverseEntryEditorPageProps) {
  const { universeId, entryId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialCategoryParam = searchParams.get('category');
  const defaultCreateCategory: UniverseEntryCategory = isValidEntryCategory(initialCategoryParam)
    ? initialCategoryParam
    : 'canon';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [universe, setUniverse] = useState<UniverseRecord | null>(null);
  const [existing, setExisting] = useState<UniverseEntryRecord | null>(null);
  const [allEntriesCache, setAllEntriesCache] = useState<UniverseEntryRecord[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [subtypeSuggestions, setSubtypeSuggestions] = useState<string[]>([]);

  const [initialForm, setInitialForm] = useState<UniverseEntryFormInput>(() =>
    makeEmptyForm(universeId ?? '', defaultCreateCategory),
  );
  const [form, setForm] = useState<UniverseEntryFormInput>(() =>
    makeEmptyForm(universeId ?? '', defaultCreateCategory),
  );
  const [initialChronologyInput, setInitialChronologyInput] = useState('');
  const [chronologyInput, setChronologyInput] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [tagInputError, setTagInputError] = useState<string | null>(null);
  const [revisionReason, setRevisionReason] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  // Synchronous guard blocks rapid same-frame double-taps before React re-renders.
  const submittingRef = useRef(false);
  // Tracks whether the creator manually customized the archiveCode on create.
  const codeManuallyEditedRef = useRef(false);
  // Prevents stale async loadData responses from overwriting state after route/mode changes.
  const loadIdRef = useRef(0);

  const loadData = async () => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    setLoadError(null);
    setSubmitError(null);
    setFieldErrors({});
    setTagDraft('');
    setTagInputError(null);
    codeManuallyEditedRef.current = false;

    try {
      if (typeof indexedDB === 'undefined') {
        throw new Error('IndexedDB is unavailable in this browser environment.');
      }
      if (!universeId) {
        if (loadId !== loadIdRef.current) return;
        setUniverse(null);
        setExisting(null);
        return;
      }

      const [foundUniverse, allEntries] = await Promise.all([
        getUniverseById(universeId),
        listAllUniverseEntriesForCodeGen(),
      ]);
      if (loadId !== loadIdRef.current) return;

      setUniverse(foundUniverse);
      setAllEntriesCache(allEntries);

      const activeInUniverse = allEntries.filter(
        (e) => e.universeId === universeId && e.deletedAt === null,
      );
      setTagSuggestions(listUniverseEntryTags(activeInUniverse));
      setSubtypeSuggestions(listUniverseEntrySubtypes(activeInUniverse));

      if (!foundUniverse || foundUniverse.deletedAt !== null) {
        setExisting(null);
        return;
      }

      if (mode === 'create') {
        const nextCode = generateNextUniverseEntryArchiveCode(defaultCreateCategory, allEntries);
        const startForm: UniverseEntryFormInput = {
          ...makeEmptyForm(foundUniverse.id, defaultCreateCategory),
          archiveCode: nextCode,
        };
        setExisting(null);
        setInitialForm(startForm);
        setForm(startForm);
        setInitialChronologyInput('');
        setChronologyInput('');
      } else if (!entryId) {
        setExisting(null);
      } else {
        const foundEntry = await getUniverseEntryById(entryId);
        if (loadId !== loadIdRef.current) return;
        if (!foundEntry || foundEntry.deletedAt !== null || foundEntry.universeId !== foundUniverse.id) {
          setExisting(null);
        } else {
          const loaded = entryToForm(foundEntry);
          const chronoStr =
            foundEntry.chronologySortKey !== null ? String(foundEntry.chronologySortKey) : '';
          setExisting(foundEntry);
          setInitialForm(loaded);
          setForm(loaded);
          setInitialChronologyInput(chronoStr);
          setChronologyInput(chronoStr);
        }
      }
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      setLoadError(err instanceof Error ? err.message : 'Unable to prepare entry editor.');
    } finally {
      if (loadId === loadIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadData();
    return () => {
      loadIdRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, universeId, entryId]);

  const categoryMeta = ENTRY_CATEGORY_META[form.category];

  // Keep any field that already holds data on the saved record visible & editable so
  // migrated v1 records (e.g., rule/symbol with eraOrDate) or edited entries never
  // silently lose populated fields when saved or when switching categories.
  const hasExistingEraOrDate = Boolean(existing && existing.eraOrDate.trim());
  const hasExistingChronology = Boolean(existing && existing.chronologySortKey !== null);
  const hasExistingLimitations = Boolean(existing && existing.limitations.trim());
  const hasExistingObjectives = Boolean(existing && existing.objectives.trim());
  const hasExistingContinuity = Boolean(
    existing && (existing.continuityKind !== null || existing.resolutionStatus !== null),
  );

  const showEraOrDate = categoryMeta.showEraOrDate || hasExistingEraOrDate;
  const showChronology = categoryMeta.showChronology || hasExistingChronology;
  const showLimitations = categoryMeta.showLimitations || hasExistingLimitations;
  const showObjectives = categoryMeta.showObjectives || hasExistingObjectives;
  const showContinuity = categoryMeta.showContinuity || hasExistingContinuity;

  const hasPreservedOtherCategoryFields = Boolean(
    existing &&
      ((!categoryMeta.showEraOrDate && hasExistingEraOrDate) ||
        (!categoryMeta.showChronology && hasExistingChronology) ||
        (!categoryMeta.showLimitations && hasExistingLimitations) ||
        (!categoryMeta.showObjectives && hasExistingObjectives) ||
        (!categoryMeta.showContinuity && hasExistingContinuity)),
  );

  const isDirty = useMemo(
    () =>
      !formsEqual(form, initialForm) ||
      chronologyInput !== initialChronologyInput ||
      tagDraft.trim().length > 0,
    [form, initialForm, chronologyInput, initialChronologyInput, tagDraft],
  );

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const updateField = <K extends keyof UniverseEntryFormInput>(
    key: K,
    value: UniverseEntryFormInput[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    clearFieldError(key);
  };

  const handleCategoryChange = (nextCategory: UniverseEntryCategory) => {
    const nextMeta = ENTRY_CATEGORY_META[nextCategory];
    setForm((prev) => {
      const nextArchiveCode =
        mode === 'create' && !codeManuallyEditedRef.current
          ? generateNextUniverseEntryArchiveCode(nextCategory, allEntriesCache)
          : prev.archiveCode;

      // Preserve category-specific draft values in state so switching back after an
      // accidental tap restores every field verbatim. Submission only validates and
      // saves visible fields (plus any pre-existing populated fields on edit).
      return {
        ...prev,
        category: nextCategory,
        archiveCode: nextArchiveCode,
      };
    });
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.category;
      if (!nextMeta.showLimitations && !hasExistingLimitations) delete next.limitations;
      if (!nextMeta.showObjectives && !hasExistingObjectives) delete next.objectives;
      if (!nextMeta.showEraOrDate && !hasExistingEraOrDate) delete next.eraOrDate;
      if (!nextMeta.showChronology && !hasExistingChronology) delete next.chronologySortKey;
      if (!nextMeta.showContinuity && !hasExistingContinuity) {
        delete next.continuityKind;
        delete next.resolutionStatus;
      }
      if (mode === 'create' && !codeManuallyEditedRef.current) delete next.archiveCode;
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const addTag = (rawInput?: string) => {
    const raw = (rawInput ?? tagDraft).trim();
    if (!raw) return;
    const candidates = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const tooLong = candidates.find((c) => c.length > 60);
    if (tooLong) {
      setTagInputError('Each tag must be 60 characters or fewer.');
      return;
    }

    setTagInputError(null);
    setForm((prev) => {
      const seen = new Set(prev.tags.map((t) => t.toLowerCase()));
      const next = [...prev.tags];
      for (const c of candidates) {
        if (!seen.has(c.toLowerCase())) {
          seen.add(c.toLowerCase());
          next.push(c);
        }
      }
      return { ...prev, tags: next };
    });
    setTagDraft('');
    clearFieldError('tags');
  };

  const removeTag = (tagToRemove: string) => {
    setForm((prev) => ({
      ...prev,
      tags: prev.tags.filter((t) => t !== tagToRemove),
    }));
  };

  const backTarget =
    mode === 'edit' && universe && existing
      ? `/bible/${universe.id}/entries/${existing.id}`
      : universeId
        ? `/bible/${universeId}/entries`
        : '/bible';

  const handleCancelClick = () => {
    if (saving || submittingRef.current) return;
    if (isDirty) {
      setDiscardOpen(true);
    } else {
      navigate(backTarget);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || submittingRef.current || !universe) return;

    // 1. Fold un-added tag chip text.
    let mergedTags = form.tags;
    const pendingTag = tagDraft.trim();
    if (pendingTag) {
      const candidates = pendingTag
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const tooLong = candidates.find((c) => c.length > 60);
      if (tooLong) {
        setTagInputError('Each tag must be 60 characters or fewer.');
        setSubmitError('Each tag must be 60 characters or fewer.');
        return;
      }
      const seen = new Set(form.tags.map((t) => t.toLowerCase()));
      mergedTags = [...form.tags];
      for (const c of candidates) {
        if (!seen.has(c.toLowerCase())) {
          seen.add(c.toLowerCase());
          mergedTags.push(c);
        }
      }
    }

    // 2. Parse chronology sort key only when visible (native or preserved existing value).
    let parsedChronology: number | null = null;
    if (showChronology) {
      const trimmedChrono = chronologyInput.trim();
      if (trimmedChrono !== '') {
        const num = Number(trimmedChrono);
        if (!Number.isFinite(num)) {
          const msg = 'Chronology sort key must be a finite number (e.g., -500, 1984, 2042.5).';
          setFieldErrors({ chronologySortKey: msg });
          setSubmitError(msg);
          return;
        }
        parsedChronology = num;
      }
    }

    // 3. Enforce locked universeId and clean ONLY genuinely unshown draft fields before validation.
    const effectiveForm: UniverseEntryFormInput = {
      ...form,
      universeId: universe.id,
      tags: mergedTags,
      limitations: showLimitations ? form.limitations : '',
      objectives: showObjectives ? form.objectives : '',
      eraOrDate: showEraOrDate ? form.eraOrDate : '',
      chronologySortKey: showChronology ? parsedChronology : null,
      continuityKind: showContinuity ? form.continuityKind : null,
      resolutionStatus: showContinuity ? form.resolutionStatus : null,
      parentEntryId: existing ? existing.parentEntryId : null,
      supersededByEntryId: existing ? existing.supersededByEntryId : null,
    };

    const now = new Date().toISOString();
    const previewMeta = existing
      ? {
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: now,
          deletedAt: existing.deletedAt,
          revision: existing.revision,
        }
      : {
          id: 'preview-validation-id',
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          revision: 1,
        };

    const validated = validateUniverseEntryDraft(effectiveForm, previewMeta);
    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setSubmitError(validated.message);
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    setFieldErrors({});
    setTagInputError(null);
    setSubmitError(null);

    try {
      if (mode === 'create') {
        const res = await createUniverseEntry(effectiveForm);
        navigate(`/bible/${universe.id}/entries/${res.record.id}`, {
          replace: true,
          state: {
            flash: `Created "${res.record.title}" (${res.record.archiveCode}).`,
          },
        });
      } else if (existing) {
        const res = await updateUniverseEntry(existing, effectiveForm, {
          reason: revisionReason.trim() || 'Entry updated',
        });
        navigate(`/bible/${universe.id}/entries/${res.record.id}`, {
          replace: true,
          state: {
            flash: res.snapshotCreated
              ? `Saved revision ${res.record.revision}. Previous version preserved in Revision History.`
              : 'No content changes detected — existing revision kept unchanged.',
          },
        });
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to save this entry to IndexedDB.',
      );
      setSaving(false);
      submittingRef.current = false;
    }
  };

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <button
            type="button"
            className="inline-link"
            style={{ minHeight: 'auto' }}
            onClick={handleCancelClick}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            {mode === 'edit' ? 'Entry Details' : 'Entries Directory'}
          </button>
          <span className="badge badge--brass">
            {mode === 'edit' && existing ? existing.archiveCode : 'New Entry'}
          </span>
        </div>
        <h1 className="display-title">
          {mode === 'edit' ? 'Edit Universe Entry' : 'Create Universe Entry'}
        </h1>
        <p className="page-header__desc">
          {mode === 'edit'
            ? 'Updates save atomically through the Stage 2 mutation layer and capture a revision snapshot of the previous version.'
            : 'Validated against the archive Zod entry schema and saved directly to your local IndexedDB database.'}
        </p>
      </header>

      {loading ? <LoadingState label="Preparing entry editor…" rows={4} /> : null}

      {!loading && loadError ? (
        <ErrorState
          title="Could not open editor"
          message={loadError}
          onRetry={() => void loadData()}
        />
      ) : null}

      {!loading && !loadError && (!universe || universe.deletedAt !== null) ? (
        <EmptyState
          icon={<AlertTriangle size={20} strokeWidth={1.6} />}
          title={universe?.deletedAt ? 'Parent universe is in Trash' : 'Universe not found'}
          description={
            universe?.deletedAt
              ? `"${universe.name}" (${universe.archiveCode}) is currently in Trash. Restore the universe before creating or editing its entries.`
              : 'The requested universe does not exist in your local IndexedDB database.'
          }
          actions={
            <>
              <Link to="/bible" className="btn btn--primary">
                Back to Universe Library
              </Link>
              {universe?.deletedAt ? (
                <Link to={`/bible/${universe.id}`} className="btn btn--secondary">
                  Open Universe Detail
                </Link>
              ) : null}
            </>
          }
        />
      ) : null}

      {!loading && !loadError && universe && !universe.deletedAt && mode === 'edit' && !existing ? (
        <EmptyState
          icon={<AlertTriangle size={20} strokeWidth={1.6} />}
          title="Entry not available for editing"
          description="This entry does not exist in this universe or is currently in Trash. Restore it from Trash before editing."
          actions={
            <>
              <Link to={`/bible/${universe.id}/entries`} className="btn btn--primary">
                Back to Entries Directory
              </Link>
              <Link to="/system/trash" className="btn btn--secondary">
                Open Trash
              </Link>
            </>
          }
        />
      ) : null}

      {!loading && !loadError && universe && !universe.deletedAt && (mode === 'create' || existing) ? (
        <form className="panel stack-md" onSubmit={handleSubmit} noValidate>
          {/* Locked Universe Banner */}
          <div className="notice-banner" role="note">
            <Info size={16} className="notice-banner__icon" aria-hidden="true" />
            <div className="stack-sm" style={{ gap: '2px' }}>
              <span className="entry-row__title">
                Universe: {universe.name}{' '}
                <span className="archive-id" style={{ marginLeft: '4px' }}>
                  {universe.archiveCode}
                </span>
              </span>
              <span className="form-field__hint">
                Locked to this universe. Moving entries between universes is intentionally disabled
                in M2 to preserve relationship integrity.
              </span>
            </div>
          </div>

          {submitError ? (
            <div className="notice-banner notice-banner--error" role="alert">
              <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
              <p className="body-muted" style={{ color: '#E7E0D3' }}>
                {submitError}
              </p>
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="form-field">
              <label htmlFor="entry-category" className="meta-label">
                Category *
              </label>
              <select
                id="entry-category"
                className={`form-select${fieldErrors.category ? ' form-select--error' : ''}`}
                value={form.category}
                onChange={(e) => handleCategoryChange(e.target.value as UniverseEntryCategory)}
                aria-invalid={!!fieldErrors.category}
                disabled={saving}
              >
                {ENTRY_CATEGORY_ORDER.map((cat) => (
                  <option key={cat} value={cat}>
                    {ENTRY_CATEGORY_META[cat].label} ({ENTRY_CATEGORY_META[cat].prefix})
                  </option>
                ))}
              </select>
              <span className="form-field__hint">{categoryMeta.description}</span>
            </div>

            <div className="form-field">
              <label htmlFor="entry-archive-code" className="meta-label">
                Archive ID *
              </label>
              <input
                id="entry-archive-code"
                type="text"
                className={`form-input font-mono${fieldErrors.archiveCode ? ' form-input--error' : ''}`}
                value={form.archiveCode}
                onChange={(e) => {
                  codeManuallyEditedRef.current = true;
                  updateField('archiveCode', e.target.value);
                }}
                placeholder={`${categoryMeta.prefix}-001`}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                aria-invalid={!!fieldErrors.archiveCode}
                aria-describedby={fieldErrors.archiveCode ? 'err-entry-code' : undefined}
                disabled={saving}
              />
              {fieldErrors.archiveCode ? (
                <span id="err-entry-code" className="form-field__error">
                  {fieldErrors.archiveCode}
                </span>
              ) : (
                <span className="form-field__hint">
                  Sequential {categoryMeta.prefix}-XXX code (skips active &amp; trashed codes).
                </span>
              )}
            </div>
          </div>

          <div className="form-field">
            <div className="form-field__head">
              <label htmlFor="entry-title" className="meta-label">
                Title *
              </label>
              <span className="form-field__hint font-mono">{form.title.length}/160</span>
            </div>
            <input
              id="entry-title"
              type="text"
              className={`form-input${fieldErrors.title ? ' form-input--error' : ''}`}
              value={form.title}
              onChange={(e) => updateField('title', e.target.value)}
              placeholder="e.g., The Salt-Clock Covenant"
              maxLength={160}
              required
              aria-invalid={!!fieldErrors.title}
              aria-describedby={fieldErrors.title ? 'err-entry-title' : undefined}
              disabled={saving}
            />
            {fieldErrors.title ? (
              <span id="err-entry-title" className="form-field__error">
                {fieldErrors.title}
              </span>
            ) : null}
          </div>

          <div className="form-field">
            <div className="form-field__head">
              <label htmlFor="entry-subtype" className="meta-label">
                Subtype (optional)
              </label>
              <span className="form-field__hint font-mono">{form.subtype.length}/60</span>
            </div>
            <input
              id="entry-subtype"
              type="text"
              list="entry-subtype-suggestions"
              className={`form-input${fieldErrors.subtype ? ' form-input--error' : ''}`}
              value={form.subtype}
              onChange={(e) => updateField('subtype', e.target.value)}
              placeholder={categoryMeta.subtypePlaceholder}
              maxLength={60}
              aria-invalid={!!fieldErrors.subtype}
              disabled={saving}
            />
            {subtypeSuggestions.length > 0 ? (
              <datalist id="entry-subtype-suggestions">
                {subtypeSuggestions.map((sub) => (
                  <option key={sub} value={sub} />
                ))}
              </datalist>
            ) : null}
            {fieldErrors.subtype ? (
              <span className="form-field__error">{fieldErrors.subtype}</span>
            ) : null}
          </div>

          <hr className="rule" />

          {/* Explicitly Separated Canon Status vs Editorial Approval */}
          <div className="stack-sm">
            <span className="section-heading">Canon &amp; Editorial Status</span>
            <p className="form-field__hint">
              These two controls are independent: <strong>Editorial Approval</strong> tracks whether
              the text is reviewed, while <strong>Canon Status</strong> controls whether stories in
              this universe must obey it as established fact.
            </p>
            <div className="form-grid-2">
              <div className="form-field">
                <label htmlFor="entry-canon-status" className="meta-label">
                  Canon Status
                </label>
                <select
                  id="entry-canon-status"
                  className={`form-select${fieldErrors.canonStatus ? ' form-select--error' : ''}`}
                  value={form.canonStatus}
                  onChange={(e) => updateField('canonStatus', e.target.value as CanonStatus)}
                  disabled={saving}
                >
                  {CANON_STATUS_ORDER.map((status) => (
                    <option key={status} value={status}>
                      {CANON_STATUS_META[status].label}
                    </option>
                  ))}
                </select>
                <span className="form-field__hint">
                  {CANON_STATUS_META[form.canonStatus].description}
                </span>
              </div>

              <div className="form-field">
                <label htmlFor="entry-approval-status" className="meta-label">
                  Editorial Approval
                </label>
                <select
                  id="entry-approval-status"
                  className={`form-select${fieldErrors.approvalStatus ? ' form-select--error' : ''}`}
                  value={form.approvalStatus}
                  onChange={(e) => updateField('approvalStatus', e.target.value as ApprovalStatus)}
                  disabled={saving}
                >
                  {APPROVAL_STATUS_ORDER.map((status) => (
                    <option key={status} value={status}>
                      {APPROVAL_STATUS_META[status].label}
                    </option>
                  ))}
                </select>
                <span className="form-field__hint">
                  {APPROVAL_STATUS_META[form.approvalStatus].description}
                </span>
              </div>
            </div>
          </div>

          <hr className="rule" />

          <div className="form-field">
            <label htmlFor="entry-summary" className="meta-label">
              Summary
            </label>
            <textarea
              id="entry-summary"
              className="form-textarea"
              style={{ minHeight: '92px' }}
              value={form.summary}
              onChange={(e) => updateField('summary', e.target.value)}
              placeholder="Concise one-to-two sentence synopsis shown in directory cards…"
              disabled={saving}
            />
          </div>

          <div className="form-field">
            <label htmlFor="entry-details" className="meta-label">
              Details
            </label>
            <textarea
              id="entry-details"
              className="form-textarea"
              style={{ minHeight: '140px' }}
              value={form.details}
              onChange={(e) => updateField('details', e.target.value)}
              placeholder="Full worldbuilding text, mechanics, origins, sensory notes, and implications…"
              disabled={saving}
            />
          </div>

          {/* Progressive Category-Specific Fields */}
          {showEraOrDate ||
          showChronology ||
          showLimitations ||
          showObjectives ||
          showContinuity ? (
            <>
              <hr className="rule" />
              <div className="stack-md">
                <span className="section-heading">{categoryMeta.label} Details</span>

                {hasPreservedOtherCategoryFields ? (
                  <div className="notice-banner" role="note">
                    <Info size={16} className="notice-banner__icon" aria-hidden="true" />
                    <p className="body-muted">
                      Previously populated fields from an earlier category or v1 migration are kept
                      visible below so nothing is silently erased when you save. Clear them only if
                      you intend to remove that data.
                    </p>
                  </div>
                ) : null}

                {showEraOrDate || showChronology ? (
                  <div className={showEraOrDate && showChronology ? 'form-grid-2' : 'stack-sm'}>
                    {showEraOrDate ? (
                      <div className="form-field">
                        <div className="form-field__head">
                          <label htmlFor="entry-era-date" className="meta-label">
                            Era / Date Label
                          </label>
                          <span className="form-field__hint font-mono">
                            {form.eraOrDate.length}/80
                          </span>
                        </div>
                        <input
                          id="entry-era-date"
                          type="text"
                          className={`form-input${fieldErrors.eraOrDate ? ' form-input--error' : ''}`}
                          value={form.eraOrDate}
                          onChange={(e) => updateField('eraOrDate', e.target.value)}
                          placeholder="e.g., Third Tide, c. 1894"
                          maxLength={80}
                          disabled={saving}
                        />
                        {fieldErrors.eraOrDate ? (
                          <span className="form-field__error">{fieldErrors.eraOrDate}</span>
                        ) : null}
                      </div>
                    ) : null}

                    {showChronology ? (
                      <div className="form-field">
                        <label htmlFor="entry-chronology-key" className="meta-label">
                          Chronology Sort Key
                        </label>
                        <input
                          id="entry-chronology-key"
                          type="number"
                          step="any"
                          inputMode="decimal"
                          className={`form-input font-mono${fieldErrors.chronologySortKey ? ' form-input--error' : ''}`}
                          value={chronologyInput}
                          onChange={(e) => {
                            setChronologyInput(e.target.value);
                            clearFieldError('chronologySortKey');
                          }}
                          placeholder="e.g., 1894 or -200"
                          aria-invalid={!!fieldErrors.chronologySortKey}
                          disabled={saving}
                        />
                        {fieldErrors.chronologySortKey ? (
                          <span className="form-field__error">{fieldErrors.chronologySortKey}</span>
                        ) : (
                          <span className="form-field__hint">
                            Numeric order for timeline sorting (optional). Leave blank if undated.
                          </span>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {showLimitations ? (
                  <div className="form-field">
                    <label htmlFor="entry-limitations" className="meta-label">
                      Limitations &amp; Consequences
                    </label>
                    <textarea
                      id="entry-limitations"
                      className="form-textarea"
                      style={{ minHeight: '96px' }}
                      value={form.limitations}
                      onChange={(e) => updateField('limitations', e.target.value)}
                      placeholder="Costs, exceptions, hard limits, or consequences if broken…"
                      disabled={saving}
                    />
                  </div>
                ) : null}

                {showObjectives ? (
                  <div className="form-field">
                    <label htmlFor="entry-objectives" className="meta-label">
                      Objectives &amp; Influence
                    </label>
                    <textarea
                      id="entry-objectives"
                      className="form-textarea"
                      style={{ minHeight: '96px' }}
                      value={form.objectives}
                      onChange={(e) => updateField('objectives', e.target.value)}
                      placeholder="Primary agenda, sphere of influence, and competing aims…"
                      disabled={saving}
                    />
                  </div>
                ) : null}

                {showContinuity ? (
                  <div className="form-grid-2">
                    <div className="form-field">
                      <label htmlFor="entry-continuity-kind" className="meta-label">
                        Continuity Classification
                      </label>
                      <select
                        id="entry-continuity-kind"
                        className={`form-select${fieldErrors.continuityKind ? ' form-select--error' : ''}`}
                        value={form.continuityKind ?? ''}
                        onChange={(e) =>
                          updateField(
                            'continuityKind',
                            (e.target.value || null) as ContinuityKind | null,
                          )
                        }
                        disabled={saving}
                      >
                        <option value="">Not classified</option>
                        {CONTINUITY_KIND_ORDER.map((kind) => (
                          <option key={kind} value={kind}>
                            {CONTINUITY_KIND_META[kind].label}
                          </option>
                        ))}
                      </select>
                      <span className="form-field__hint">
                        {form.continuityKind
                          ? CONTINUITY_KIND_META[form.continuityKind].description
                          : 'Classify as Intentional Mystery to exclude it from contradiction warnings.'}
                      </span>
                    </div>

                    <div className="form-field">
                      <label htmlFor="entry-resolution-status" className="meta-label">
                        Resolution Status
                      </label>
                      <select
                        id="entry-resolution-status"
                        className={`form-select${fieldErrors.resolutionStatus ? ' form-select--error' : ''}`}
                        value={form.resolutionStatus ?? ''}
                        onChange={(e) =>
                          updateField(
                            'resolutionStatus',
                            (e.target.value || null) as ContinuityResolutionStatus | null,
                          )
                        }
                        disabled={saving}
                      >
                        <option value="">Not set</option>
                        {RESOLUTION_STATUS_ORDER.map((status) => (
                          <option key={status} value={status}>
                            {RESOLUTION_STATUS_META[status].label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          <hr className="rule" />

          {/* Decision Reason */}
          <div className="form-field">
            <label htmlFor="entry-decision-reason" className="meta-label">
              Canonical Decision Reason (optional)
            </label>
            <textarea
              id="entry-decision-reason"
              className="form-textarea"
              style={{ minHeight: '84px' }}
              value={form.decisionReason}
              onChange={(e) => updateField('decisionReason', e.target.value)}
              placeholder="Document why this fact was confirmed, revised, or deprecated…"
              disabled={saving}
            />
          </div>

          {/* Tags Chip Editor */}
          <div className="form-field">
            <label htmlFor="entry-tag-input" className="meta-label">
              Tags
            </label>
            <div className="toolbar-row">
              <input
                id="entry-tag-input"
                type="text"
                list="entry-tag-suggestions"
                className={`form-input${tagInputError || fieldErrors.tags ? ' form-input--error' : ''}`}
                value={tagDraft}
                onChange={(e) => {
                  setTagDraft(e.target.value);
                  if (tagInputError) setTagInputError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    addTag();
                  }
                }}
                placeholder="Add a tag (e.g., tidal, forbidden)"
                disabled={saving}
              />
              {tagSuggestions.length > 0 ? (
                <datalist id="entry-tag-suggestions">
                  {tagSuggestions.map((tag) => (
                    <option key={tag} value={tag} />
                  ))}
                </datalist>
              ) : null}
              <button
                id="btn-add-entry-tag"
                type="button"
                className="btn btn--secondary"
                onClick={() => addTag()}
                disabled={saving || !tagDraft.trim()}
              >
                <Plus size={15} aria-hidden="true" />
                Add
              </button>
            </div>
            {tagInputError || fieldErrors.tags ? (
              <span className="form-field__error">{tagInputError ?? fieldErrors.tags}</span>
            ) : (
              <span className="form-field__hint">
                Press Enter or Add (max 60 characters per tag). Comma-separated values supported.
              </span>
            )}
            {form.tags.length > 0 ? (
              <div className="cluster" style={{ gap: '6px', paddingTop: '4px' }}>
                {form.tags.map((tag) => (
                  <span key={tag} className="badge badge--brass" style={{ gap: '4px' }}>
                    <span>{tag}</span>
                    <button
                      type="button"
                      aria-label={`Remove tag ${tag}`}
                      onClick={() => removeTag(tag)}
                      disabled={saving}
                      style={{
                        background: 'transparent',
                        border: 0,
                        color: 'inherit',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          {existing && (existing.parentEntryId || existing.supersededByEntryId) ? (
            <div className="notice-banner" role="note">
              <Info size={16} className="notice-banner__icon" aria-hidden="true" />
              <p className="body-muted">
                Existing parent/superseding links are preserved automatically when you save.
                Interactive relationship editing arrives in a later Stage 4 milestone.
              </p>
            </div>
          ) : null}

          {mode === 'edit' ? (
            <div className="form-field">
              <label htmlFor="entry-revision-reason" className="meta-label">
                Revision Note (optional)
              </label>
              <input
                id="entry-revision-reason"
                type="text"
                className="form-input"
                value={revisionReason}
                onChange={(e) => setRevisionReason(e.target.value)}
                placeholder="e.g., Clarified limitations and updated era label"
                maxLength={140}
                disabled={saving}
              />
            </div>
          ) : null}

          <div className="sticky-form-actions">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleCancelClick}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              id="btn-save-entry"
              type="submit"
              className="btn btn--primary"
              disabled={saving}
            >
              <Save size={16} aria-hidden="true" />
              {saving ? 'Saving…' : mode === 'edit' ? 'Save Changes' : 'Create Entry'}
            </button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={discardOpen}
        title="Discard unsaved changes?"
        description="Your edits to this universe entry have not been saved to IndexedDB yet."
        confirmLabel="Discard changes"
        variant="danger"
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          navigate(backTarget);
        }}
      />
    </div>
  );
}
