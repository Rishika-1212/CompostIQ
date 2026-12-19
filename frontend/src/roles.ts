import type { PageId, Role, UnitCommandType } from './types';

export type Permission =
  | 'unit.command' // stirrer, mist, add waste, calibrate
  | 'unit.override' // open lid / pause safety override
  | 'batch.manage' // move batches, sign inspections
  | 'reuse.log' // log internal garden reuse
  | 'market.order' // place B2B orders
  | 'market.moderate' // pause / resume listings
  | 'impact.export' // download compliance CSV
  | 'ledger.full'; // see full ledger hashes

export interface RoleConfig {
  id: Role;
  label: string;
  persona: string;
  personaTitle: string;
  initials: string;
  summary: string;
  pages: PageId[];
  permissions: Permission[];
}

export const ROLE_ORDER: Role[] = ['society_admin', 'operator', 'buyer', 'platform_admin'];

const ALL_PAGES: PageId[] = ['overview', 'batches', 'marketplace', 'impact'];

export const ROLES: Record<Role, RoleConfig> = {
  society_admin: {
    id: 'society_admin',
    label: 'Society Admin',
    persona: 'Meera Kulkarni',
    personaTitle: 'Society secretary',
    initials: 'MK',
    summary: 'Watches the unit, logs garden reuse and downloads compliance reports.',
    pages: ALL_PAGES,
    permissions: ['unit.override', 'reuse.log', 'impact.export'],
  },
  operator: {
    id: 'operator',
    label: 'Operator',
    persona: 'Rishika L.',
    personaTitle: 'Unit operator',
    initials: 'RL',
    summary: 'Runs the unit, moves batches through their gates and signs inspections.',
    pages: ALL_PAGES,
    permissions: ['unit.command', 'unit.override', 'batch.manage', 'reuse.log'],
  },
  buyer: {
    id: 'buyer',
    label: 'Buyer',
    persona: 'GreenRoots Nursery',
    personaTitle: 'B2B buyer, Parel',
    initials: 'GR',
    summary: 'Checks compost passports and orders bags for the nursery.',
    pages: ['marketplace'],
    permissions: ['market.order'],
  },
  platform_admin: {
    id: 'platform_admin',
    label: 'Platform Admin',
    persona: 'CompostIQ Ops',
    personaTitle: 'Platform admin',
    initials: 'CO',
    summary: 'Audits passport ledgers, pauses listings and exports reports.',
    pages: ALL_PAGES,
    permissions: ['unit.override', 'market.moderate', 'impact.export', 'ledger.full'],
  },
};

export function can(role: Role, permission: Permission): boolean {
  return ROLES[role].permissions.includes(permission);
}

export function canRunCommand(role: Role, command: UnitCommandType): boolean {
  return command === 'TOGGLE_LID' || command === 'RESET_FAULT' ? can(role, 'unit.override') : can(role, 'unit.command');
}
