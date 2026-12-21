type Store=(operation:string,payload:object)=>Promise<unknown>;
type Result=Promise<{status:number;body:unknown}>;
type Config={site:string;sources:ReadonlyMap<string,{name:string}>;loadToken?:()=>Promise<string|null>};
export function marketSettings(env:Readonly<Record<string,string|undefined>>):Config|null;
export function approvals(env:Readonly<Record<string,string|undefined>>):{approval:boolean;writes:boolean;autoAccept:boolean;deliverooWrites:boolean};
export function ingest(request:Request,cfg:Config,store:Store):Result;
export function marketAction(input:{action:string},cfg:Config,store:Store):Result;
export function recover(cfg:Config,stores:{list:Store;record:Store}):Result;
