export type HealthGap={name:string;label:string;why:string};
export type ConfigurationHealth={managed:boolean;reading:boolean;gaps:HealthGap[];warnings:string[];notes:string[];
  sources:{name:string;client:boolean;courier:boolean;collection:boolean}[];writes:boolean;autoAccept:boolean;scope:string};
export type QueueHealth={active:number;unmatched:number;historical:number;conflicts:number;recovered:number;lastSeen:string;lastVia:string};
export function configurationHealth(env:Readonly<Record<string,string|undefined>>):ConfigurationHealth;
export function queueHealth(tickets:unknown,now?:number):QueueHealth;
