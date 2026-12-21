type View={id:string;status:string;diagnostic?:string;historical?:boolean;pending?:boolean;conflict?:boolean};
export function alertIds(tickets:readonly View[]):string[];
export function printDecision(ticket:View,printed:ReadonlySet<string>):{allowed:false;reason:string}|{allowed:true;copy:boolean};
