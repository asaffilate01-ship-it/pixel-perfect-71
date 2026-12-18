export function hosted(options: {
  callbackAdmin:boolean; webAuthorize?:boolean; flytCreator:string; client: string; secret: string; identity: string; cookies: string;
  input: {action:string};
}): Promise<{body:unknown;status:number;setCookie?:string}>;
