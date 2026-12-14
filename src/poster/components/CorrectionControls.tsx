import { usePosterStore } from '../store/posterStore';

export function CorrectionControls({ busy }: { busy: boolean }) {
  const mode = usePosterStore(s => s.correctionMode);
  const size = usePosterStore(s => s.correctionSize);
  const margin = usePosterStore(s => s.correctionMargin);
  const selected = usePosterStore(s => s.selectedIds.length === 1 ? s.elements.find(el => el.id === s.selectedIds[0]) : null);
  const store = usePosterStore.getState();
  const gap = mode === 'gap';
  const valid = selected?.type === 'image' && !selected.locked;
  return (
    <div className="pointer-events-none sticky left-0 top-2 z-[60] flex h-0 w-full justify-center px-2">
      <div className="pointer-events-auto flex h-fit max-w-full flex-col gap-2 rounded-lg border border-zinc-200 bg-white/95 px-3 py-2 text-xs text-zinc-700 shadow-lg dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-200"
        onPointerDown={event => event.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <strong>Correction</strong>
          {(['brush', 'gap'] as const).map(choice => (
            <button type="button" key={choice} disabled={busy} aria-pressed={mode === choice}
              onClick={() => store.setCorrectionMode(choice)}
              className="rounded px-2 py-1 font-medium aria-pressed:bg-emerald-100 aria-pressed:text-emerald-900">
              {choice === 'gap' ? 'Fill gap' : 'Brush'}
            </button>
          ))}
          <label className="flex items-center gap-1">
            {gap ? 'Edge cleanup' : 'Size'}
            <input type="range" disabled={busy} min={gap ? 0 : 2} max={gap ? 12 : 120} value={gap ? margin : size}
              className="w-20 accent-emerald-700"
              onChange={event => (gap ? store.setCorrectionMargin : store.setCorrectionSize)(Number(event.target.value))} />
            <span className="w-10 tabular-nums">{gap ? margin : size} px</span>
          </label>
          <button type="button" onClick={() => store.setActiveTool('select')} title={busy ? 'Cancel this correction' : 'Finish correcting (Esc)'}
            className="rounded bg-[#1b7340] px-3 py-1 font-semibold text-white hover:bg-[#155b33]">{busy ? 'Cancel' : 'Done'}</button>
        </div>
        <span className="text-center" role="status">
          {valid ? <><strong>{selected.layerName || 'Image'}</strong> · {gap
            ? 'Click inside a transparent gap to repair it and its rim.'
            : 'Paint over an unwanted edge to blend it with nearby pixels.'}</>
            : 'Select an unlocked image in Layers.'}
        </span>
      </div>
    </div>
  );
}
