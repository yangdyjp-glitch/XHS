import { compassPath } from "../../lib/module-path.js";
export function GroupIcon({name, size=17}: {name: string; size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><use href={compassPath("/ui/icons.svg")+"#"+name}/></svg>;
}
