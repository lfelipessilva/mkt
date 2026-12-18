import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, Clock, Layers, Plus, Trash2 } from "lucide-react";
import {
  getRoutineSettings,
  saveRoutineSettings,
  type RoutineSettings,
} from "../api";
import type { PostWindow } from "../types";
import {
  Badge,
  Button,
  cn,
  InlineAlert,
  Input,
  PageHeader,
  SectionCard,
  Toast,
  useToast,
} from "../ui";

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_WINDOWS = 6;
const COUNT_OPTIONS = [1, 2, 3, 4, 5, 6] as const;
const WINDOW_COLORS = [
  "bg-blue-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-violet-500",
  "bg-pink-500",
  "bg-cyan-500",
] as const;
const TIMELINE_MARKS = ["00h", "06h", "12h", "18h", "24h"] as const;

function toMinutes(value: string): number | null {
  if (!TIME_RE.test(value)) return null;
  const [hours, minutes] = value.split(":");
  return Number(hours) * 60 + Number(minutes);
}

function toTime(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function nextDefaultWindow(windows: PostWindow[]): PostWindow {
  const busy = windows
    .map((win) => {
      const start = toMinutes(win.start);
      const end = toMinutes(win.end);
      return start !== null && end !== null ? ([start, end] as const) : null;
    })
    .filter((range): range is readonly [number, number] => range !== null);

  for (let start = 6 * 60; start + 120 <= 23 * 60; start += 30) {
    const end = start + 120;
    if (busy.every(([busyStart, busyEnd]) => !(start < busyEnd && busyStart < end))) {
      return {
        id: `window_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        start: toTime(start),
        end: toTime(end),
      };
    }
  }

  return {
    id: `window_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    start: "14:00",
    end: "16:00",
  };
}

export function validateWindows(windows: PostWindow[]): Record<number, string> {
  const errors: Record<number, string> = {};

  if (windows.length === 0) {
    errors[0] = "Adicione pelo menos uma janela de horário.";
    return errors;
  }

  windows.forEach((win, index) => {
    if (!TIME_RE.test(win.start) || !TIME_RE.test(win.end)) {
      errors[index] = "Use o formato HH:mm.";
      return;
    }
    if (win.start >= win.end) {
      errors[index] = "O horário de início deve ser anterior ao de fim.";
    }
  });

  for (let i = MAX_WINDOWS; i < windows.length; i++) {
    if (!errors[i]) {
      errors[i] = `Permitido no máximo ${MAX_WINDOWS} janelas de horário.`;
    }
  }

  for (let i = 0; i < windows.length; i++) {
    if (errors[i]) continue;
    const aStart = toMinutes(windows[i].start);
    const aEnd = toMinutes(windows[i].end);
    if (aStart === null || aEnd === null) continue;

    for (let j = i + 1; j < windows.length; j++) {
      if (errors[j]) continue;
      const bStart = toMinutes(windows[j].start);
      const bEnd = toMinutes(windows[j].end);
      if (bStart === null || bEnd === null) continue;

      if (aStart < bEnd && bStart < aEnd) {
        if (!errors[i]) errors[i] = `Sobreposição com a Janela ${j + 1}.`;
        if (!errors[j]) errors[j] = `Sobreposição com a Janela ${i + 1}.`;
      }
    }
  }

  return errors;
}

function sameRoutine(
  saved: RoutineSettings,
  count: number,
  windows: PostWindow[]
): boolean {
  if (saved.count_per_day !== count) return false;
  if (saved.windows.length !== windows.length) return false;
  return saved.windows.every((win, index) => {
    const current = windows[index];
    return (
      win.id === current.id &&
      win.start === current.start &&
      win.end === current.end
    );
  });
}

export function RoutinePage(): React.JSX.Element {
  const [saved, setSaved] = useState<RoutineSettings | null>(null);
  const [windows, setWindows] = useState<PostWindow[]>([]);
  const count = windows.length;
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const { toast, showToast, dismissToast } = useToast();

  const loadRoutine = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setSaveError(null);
    try {
      const data = await getRoutineSettings();
      setSaved(data);
      setWindows(data.windows);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Erro ao carregar a rotina."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRoutine();
  }, [loadRoutine]);

  const errors = useMemo(() => validateWindows(windows), [windows]);
  const hasErrors = Object.keys(errors).length > 0;
  const dirty = saved !== null && !sameRoutine(saved, count, windows);

  const handleWindowChange = (
    index: number,
    field: "start" | "end",
    value: string
  ) => {
    setWindows((prev) =>
      prev.map((win, i) => (i === index ? { ...win, [field]: value } : win))
    );
  };

  const handleSetCount = (nextCount: number) => {
    setWindows((prev) => {
      if (nextCount === prev.length) return prev;
      if (nextCount < prev.length) return prev.slice(0, nextCount);
      const next = [...prev];
      while (next.length < nextCount) {
        next.push(nextDefaultWindow(next));
      }
      return next;
    });
  };

  const handleAddWindow = () => {
    setWindows((prev) => {
      if (prev.length >= MAX_WINDOWS) return prev;
      return [...prev, nextDefaultWindow(prev)];
    });
  };

  const handleRemoveWindow = (index: number) => {
    setWindows((prev) =>
      prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)
    );
  };

  const handleDiscard = () => {
    if (!saved) return;
    setWindows(saved.windows);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!saved || !dirty || hasErrors || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const data = await saveRoutineSettings({
        count_per_day: count,
        windows,
      });
      setSaved(data);
      setWindows(data.windows);
      showToast("Rotina atualizada", "success");
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "Erro ao salvar a rotina."
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-2" data-testid="routine-page">
        <PageHeader
          icon={<CalendarClock className="h-5 w-5" />}
          title="Rotina de Postagem"
          description="Defina a quantidade diária de carrosséis e as janelas de horário usadas no despacho automático."
        />
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="h-40 animate-pulse rounded-lg bg-slate-200/70" />
          <div className="h-72 animate-pulse rounded-lg bg-slate-200/70" />
        </div>
      </div>
    );
  }

  if (loadError || !saved) {
    return (
      <div className="flex flex-col gap-2" data-testid="routine-page">
        <PageHeader
          icon={<CalendarClock className="h-5 w-5" />}
          title="Rotina de Postagem"
          description="Defina a quantidade diária de carrosséis e as janelas de horário usadas no despacho automático."
        />
        <InlineAlert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{loadError ?? "Erro ao carregar a rotina."}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadRoutine()}
              data-testid="button-retry-routine"
            >
              Tentar novamente
            </Button>
          </div>
        </InlineAlert>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="routine-page">
      <PageHeader
        icon={<CalendarClock className="h-5 w-5" />}
        title="Rotina de Postagem"
        description="Defina a quantidade diária de carrosséis e as janelas de horário usadas no despacho automático."
      />

      <Toast toast={toast} onClose={dismissToast} />

      {saveError && (
        <InlineAlert tone="error" onClose={() => setSaveError(null)}>
          {saveError}
        </InlineAlert>
      )}

      <SectionCard
        title="Posts por dia por conta"
        description="Escolha quantos carrosséis serão gerados diariamente para cada conta ativa."
        icon={<Layers className="h-4 w-4" />}
        data-testid="card-count"
      >
        <div className="flex flex-col gap-2.5">
          <div
            className="grid grid-cols-3 gap-2 sm:grid-cols-6"
            role="group"
            aria-label="Posts por dia por conta"
          >
            {COUNT_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={count === option}
                onClick={() => handleSetCount(option)}
                disabled={saving}
                className={cn(
                  "h-8 rounded-lg border text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:cursor-not-allowed disabled:opacity-60",
                  count === option
                    ? "border-blue-600 bg-blue-600 text-white shadow-sm"
                    : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-slate-50"
                )}
                data-testid={`count-option-${option}`}
              >
                {option}
              </button>
            ))}
          </div>
          <p
            className="text-xs text-slate-600"
            data-testid="routine-count-summary"
          >
            {count} {count === 1 ? "carrossel" : "carrosséis"} por dia para cada
            conta ativa
          </p>
        </div>
      </SectionCard>

      <SectionCard
        title="Janelas de horário"
        description="Defina até 6 intervalos sem sobreposição para o sorteio dos horários."
        icon={<Clock className="h-4 w-4" />}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={handleAddWindow}
            disabled={windows.length >= MAX_WINDOWS || saving}
            data-testid="button-add-window"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Adicionar janela</span>
          </Button>
        }
        data-testid="card-windows"
      >
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-2">
            {windows.map((win, index) => {
              const error = errors[index];
              return (
                <div
                  key={win.id}
                  className="flex flex-col gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2"
                  data-testid={`window-row-${index}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">
                      Janela {index + 1}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-500">
                        Início
                        <span className="w-32">
                          <Input
                            type="time"
                            value={win.start}
                            onChange={(e) =>
                              handleWindowChange(index, "start", e.target.value)
                            }
                            disabled={saving}
                            aria-invalid={Boolean(error)}
                            aria-label={`Início da Janela ${index + 1}`}
                            data-testid={`window-start-${index}`}
                          />
                        </span>
                      </label>
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-500">
                        Fim
                        <span className="w-32">
                          <Input
                            type="time"
                            value={win.end}
                            onChange={(e) =>
                              handleWindowChange(index, "end", e.target.value)
                            }
                            disabled={saving}
                            aria-invalid={Boolean(error)}
                            aria-label={`Fim da Janela ${index + 1}`}
                            data-testid={`window-end-${index}`}
                          />
                        </span>
                      </label>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-red-500 hover:bg-red-50 hover:text-red-600"
                        onClick={() => handleRemoveWindow(index)}
                        disabled={windows.length === 1 || saving}
                        title="Remover janela"
                        aria-label={`Remover Janela ${index + 1}`}
                        data-testid={`window-remove-${index}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  {error && (
                    <p
                      className="text-xs font-medium text-red-600"
                      data-testid={`window-error-${index}`}
                    >
                      {error}
                    </p>
                  )}
                </div>
              );
            })}
            {windows.length === 0 && errors[0] && (
              <p className="text-xs font-medium text-red-600">{errors[0]}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5" data-testid="windows-timeline">
            <div className="relative h-6 overflow-hidden rounded-full bg-slate-100">
              {windows.map((win, index) => {
                const start = toMinutes(win.start);
                const end = toMinutes(win.end);
                if (start === null || end === null || end <= start) return null;
                const left = (start / 1440) * 100;
                const width = ((end - start) / 1440) * 100;
                return (
                  <div
                    key={win.id}
                    className={cn(
                      "absolute inset-y-0",
                      WINDOW_COLORS[index % WINDOW_COLORS.length]
                    )}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    title={`Janela ${index + 1}: ${win.start}–${win.end}`}
                  />
                );
              })}
            </div>
            <div className="flex justify-between text-[10px] font-medium text-slate-400">
              {TIMELINE_MARKS.map((mark) => (
                <span key={mark}>{mark}</span>
              ))}
            </div>
          </div>
        </div>
      </SectionCard>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {dirty && (
            <Badge tone="amber" data-testid="dirty-badge">
              Alterações não salvas
            </Badge>
          )}
          <p className="text-xs text-slate-500" data-testid="routine-timezone">
            Fuso horário: {saved.timezone}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={handleDiscard}
            disabled={!dirty || saving}
            data-testid="button-discard-routine"
          >
            Descartar
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            disabled={!dirty || hasErrors || saving}
            isLoading={saving}
            data-testid="button-save-routine"
          >
            Salvar alterações
          </Button>
        </div>
      </div>
    </div>
  );
}
