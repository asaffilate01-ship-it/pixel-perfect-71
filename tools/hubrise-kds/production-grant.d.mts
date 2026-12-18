type Settings={client:string;secret:string;site:string};
type Store=(op:string,arg:object)=>Promise<unknown>;
export function grantSettings(env:Readonly<Record<string,string|undefined>>):Settings|null;
export function managedToken(settings:Settings|null,store:Store):Promise<string|null>;
export function productionGrant(input:{action:string;state?:string|undefined;code?:string|undefined},settings:Settings|null,store:Store):Promise<{body:unknown;status:number}>;
export function managedProductionAction(input:{action:string;state?:string|undefined;code?:string|undefined},env:Readonly<Record<string,string|undefined>>,store:Store,checkQueue:()=>Promise<boolean>):Promise<{body:unknown;status:number}>;
