export const actions:Record<string,string[]>;
export const label:Record<string,string>;
export function simulationDriver(channel:string):string|undefined;
type Observation = {id:string;status:string;deliveryStatus?:string;courierManaged?:boolean;conflict?:boolean};
export function allowed(ticket:Observation):string[];
export function observe<T extends Observation>(memory:Map<string,unknown>,ticket:T,record:(event:string,fields:{id:string;status:string})=>void):T & {conflict:boolean};
