import type { CSSProperties } from 'react';
import { Icon, type IconName } from './components.js';
import './topic-icon.css';

type TopicIconPalette = {
  icon: IconName;
  light: readonly [start: string, end: string];
  dark: readonly [start: string, end: string];
};

const palettes = {
  'connect-apps': {
    icon: 'plug-connection',
    light: ['#ecfeff', '#cffafe'],
    dark: ['#1f424a', '#17333a'],
  },
  'sync-memory': {
    icon: 'memory',
    light: ['#eef2ff', '#e0e7ff'],
    dark: ['#313659', '#252a47'],
  },
  'intro-work': {
    icon: 'robot-companion',
    light: ['#fff1f2', '#ffe4e6'],
    dark: ['#522f37', '#41232b'],
  },
  projects: {
    icon: 'goals',
    light: ['#eff6ff', '#dbeafe'],
    dark: ['#2a3f5f', '#20314b'],
  },
  meetings: {
    icon: 'calendar',
    light: ['#eef4ff', '#dce8ff'],
    dark: ['#2b4058', '#223247'],
  },
  messages: {
    icon: 'chat',
    light: ['#ebfcf5', '#d8faeb'],
    dark: ['#234638', '#1a352d'],
  },
  'industry-watch': {
    icon: 'binoculars',
    light: ['#fff4e7', '#ffead7'],
    dark: ['#523b2b', '#412e21'],
  },
  deadlines: {
    icon: 'bell',
    light: ['#fff9df', '#fff0bd'],
    dark: ['#4d4427', '#3d351f'],
  },
  'daily-plan': {
    icon: 'checklist',
    light: ['#fff0f4', '#ffdeeb'],
    dark: ['#513347', '#42283a'],
  },
  'weekly-report': {
    icon: 'progress-feed',
    light: ['#f7edff', '#efdefb'],
    dark: ['#453154', '#362741'],
  },
  'clean-backlog': {
    icon: 'folder',
    light: ['#f0fdfa', '#ccfbf1'],
    dark: ['#204542', '#183634'],
  },
  documents: {
    icon: 'file',
    light: ['#f7edff', '#efdefb'],
    dark: ['#453154', '#362741'],
  },
  todos: {
    icon: 'checklist',
    light: ['#fff0f4', '#ffdeeb'],
    dark: ['#513347', '#42283a'],
  },
  inspection: {
    icon: 'binoculars',
    light: ['#fff4e7', '#ffead7'],
    dark: ['#523b2b', '#412e21'],
  },
  discover: {
    icon: 'ideas',
    light: ['#fff9df', '#fff0bd'],
    dark: ['#4d4427', '#3d351f'],
  },
  progress: {
    icon: 'globe',
    light: ['#fff4f3', '#ffe2e3'],
    dark: ['#53363a', '#422a30'],
  },
  goal: {
    icon: 'goals',
    light: ['#f0f2ff', '#e4e9ff'],
    dark: ['#343b59', '#2a304a'],
  },
} as const satisfies Record<string, TopicIconPalette>;

export type TopicIconKind = keyof typeof palettes;
export const topicIconPalettes: Readonly<Record<TopicIconKind, TopicIconPalette>> = palettes;

export function isTopicIconKind(id: string): id is TopicIconKind {
  return Object.hasOwn(topicIconPalettes, id);
}

export function TopicIcon({
  kind,
  size = 'card',
  mode,
}: {
  kind: TopicIconKind;
  size?: 'card' | 'compact' | 'menu';
  mode?: 'light' | 'dark';
}) {
  const { icon, light, dark } = topicIconPalettes[kind];
  const style = {
    '--topic-icon-light-start': light[0],
    '--topic-icon-light-end': light[1],
    '--topic-icon-dark-start': dark[0],
    '--topic-icon-dark-end': dark[1],
  } as CSSProperties;

  return (
    <span className="topic-icon" data-size={size} data-mode={mode} aria-hidden="true" style={style}>
      <span className="topic-icon-visual">
        <Icon name={icon} />
      </span>
    </span>
  );
}
