import { Request } from 'express';

export interface AuthUser {
  userId: string;
  email: string;
  displayName: string;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export type CampaignRole = 'dm' | 'player';
export type CampaignMode = 'adventuring' | 'combat' | 'rest';
export type RestType = 'short' | 'long';
export type CombatantType = 'player_character' | 'enemy' | 'npc';
