/** „X gagne de 5 ou +” to X −4,5, a „X ne perd pas ou perd de 4 ou -” to X +4,5. */
export function betclicLabel(s: string): string {
  const win = /^(.*?) gagne de (\d+) ou \+$/.exec(s), lose = /^(.*?) ne perd pas ou perd de (\d+) ou -$/.exec(s);
  if (win) return `${win[1]} (-${Number(win[2]) - 0.5})`; if (lose) return `${lose[1]} (+${Number(lose[2]) + 0.5})`;
  const t = s.replace(/ gagne & (?=[+-] de )/, " & ").replace(/(^|\s)\+ de (?=\d)/, "$1Powyżej ").replace(/(^|\s)- de (?=\d)/, "$1Poniżej ");
  return t === "Nul" || t === "Match nul" ? "X" : t === "Oui" ? "Tak" : t === "Non" ? "Nie" : t;
}
