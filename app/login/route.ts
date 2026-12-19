import {GET as renderTracker} from '../route';
export const dynamic='force-dynamic';
export function GET(request:Request){return renderTracker(request);}
