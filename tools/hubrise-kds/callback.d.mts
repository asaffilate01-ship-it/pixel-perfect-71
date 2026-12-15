export function callback(request: Request, secret: string,
  save: (event: {event_id:string;order_id:string;cancelled:boolean}) => Promise<void>
): Promise<number>;
