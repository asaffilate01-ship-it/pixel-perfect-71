export function hosted(options: {
  flytCreator:string; client: string; secret: string; identity: string; cookies: string;
  input: {action:string};
}): Promise<{body:unknown;status:number;setCookie?:string}>;
