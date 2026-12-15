type Store=(operation:string,payload:object)=>Promise<unknown>;
type Result=Promise<{status:number;body:unknown}>;
type Config={site:string};
export function marketSettings(env:Readonly<Record<string,string|undefined>>):Config|null;
export function ingest(request:Request,cfg:Config,store:Store):Result;
export function marketAction(input:{action:string},cfg:Config,store:Store):Result;
