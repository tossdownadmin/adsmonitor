/** Runs before paint (inlined in <head>) so the page never flashes the wrong theme. */
export const themeBootScript = `try{var m=localStorage.getItem('theme')||'system';var d=m==='dark'||(m==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light'}catch(e){}`;

