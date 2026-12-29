/**
 * Interactive list picker for the coding-agent TUI.
 *
 * Used for `/model` and `/provider`. The controller owns its own key handling
 * so the app's single key dispatcher can hand it every key while it is open,
 * and it repaints only the live region. `render` is pure given the state, which
 * keeps the picker testable without a terminal.
 */

import { style } from "../coder/style.ts";
import { fitAnsi } from "./width.ts";

export interface PickerItem {
  id: string;
  label: string;
  note?: string;
  disabled?: boolean;
}

export interface PickerState {
  title: string;
  items: PickerItem[];
  current?: string;
  filter: string;
  index: number;
}

export function createPickerState(title: string, items: PickerItem[], current?: string): PickerState {
  const index = Math.max(0, items.findIndex((item) => item.id === current));
  return { title, items, ...(current ? { current } : {}), filter: "", index };
}

export function filterItems(state: PickerState): PickerItem[] {
  const filter = state.filter.toLowerCase();
  return filter ? state.items.filter((item) => `${item.id} ${item.label}`.toLowerCase().includes(filter)) : state.items;
}

/** Apply a navigation key. Returns the id to confirm, null to cancel, undefined to keep going. */
export function pickerKey(state: PickerState, key: { name: string; char?: string }): { done: false } | { done: true; value: string | null } {
  const items = filterItems(state);
  switch (key.name) {
    case "escape":
    case "ctrl-c":
      return { done: true, value: null };
    case "enter": {
      const picked = items[state.index];
      if (!picked || picked.disabled) return { done: false };
      return { done: true, value: picked.id };
    }
    case "up":
      state.index = Math.max(0, state.index - 1);
      return { done: false };
    case "down":
      state.index = Math.min(Math.max(0, items.length - 1), state.index + 1);
      return { done: false };
    case "backspace":
      state.filter = state.filter.slice(0, -1);
      state.index = 0;
      return { done: false };
    case "char":
      state.filter += key.char ?? "";
      state.index = 0;
      return { done: false };
    default:
      return { done: false };
  }
}

/** Render rows for the live region. */
export function renderPicker(state: PickerState, width: number, maxHeight = 8): string[] {
  const items = filterItems(state);
  const lines: string[] = [];
  const title = `${style.bold(state.title)}${state.filter ? ` ${style.dim(`filter: ${state.filter}`)}` : ""}`;
  lines.push(fitAnsi(title, width));
  const maxRows = Math.max(3, maxHeight);
  const start = Math.max(0, Math.min(state.index - maxRows + 1, Math.max(0, items.length - maxRows)));
  for (let i = start; i < Math.min(items.length, start + maxRows); i++) {
    const item = items[i]!;
    const selected = i === state.index;
    const marker = selected ? style.cyan(style.bold("❯")) : " ";
    const name = selected ? style.bold(item.label) : item.label;
    const current = item.id === state.current ? style.green(" ● current") : "";
    const note = item.note ? style.dim(`  ${item.note}`) : "";
    const disabled = item.disabled ? style.dim(" (unavailable)") : "";
    lines.push(fitAnsi(`  ${marker} ${name}${current}${note}${disabled}`, width));
  }
  if (items.length === 0) lines.push(style.dim("  no matches"));
  lines.push(style.dim("  ↑↓ select · enter confirm · esc cancel · type to filter"));
  return lines;
}
