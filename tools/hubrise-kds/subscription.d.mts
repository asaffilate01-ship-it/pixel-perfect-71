export function productionSubscription(cfg:{site:string},register:boolean):Promise<"registered"|"absent"|"conflict"|"unknown">;
export function subscription(token:string,register:boolean):Promise<string>;

export function productionConnection(cfg:{site:string}, register:boolean):Promise<{subscription:string;resources?:Record<string,string>}>;
