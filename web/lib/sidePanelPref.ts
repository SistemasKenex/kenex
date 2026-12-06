'use client';
import { usePanelPref } from './panelPref';

// Inbox contact panel open/closed, remembered per user in localStorage.
// No saved preference: open on wide screens, collapsed below 1280 px. "]" toggles it.
const NARROW = 1280;
const wide = () => window.innerWidth >= NARROW;

export function useSidePanelPref(userId: string | null): [boolean, () => void] {
  return usePanelPref('inbox.side', userId, wide, ']');
}

// Inbox conversation list (left column). No saved preference: open. "[" toggles it.
const always = () => true;
export function useListPanelPref(userId: string | null): [boolean, () => void] {
  return usePanelPref('inbox.list', userId, always, '[');
}

// Main navigation (left rail), desktop and tablet only; phones use the drawer. No saved preference: open.
export function useNavPref(userId: string | null): [boolean, () => void] {
  return usePanelPref('nav', userId, always);
}
