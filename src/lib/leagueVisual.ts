/**
 * Client-safe league visuals. The full catalogue in leagues.ts (tiers,
 * generation scope, invariants) is server/admin weight; client components
 * only need a flag/crest, name and country. Importing leagues.ts from a
 * client component shipped the whole catalogue in first-load JS and pushed
 * the league page over its 160 KB budget when competitions were added.
 * Keep this compact table in sync with LEAGUE_CATALOGUE (check:league-expansion
 * asserts every catalogued id resolves here).
 */
// id|name|country|flagCode ("cup" = competition crest)
const TABLE =
  "39|Premier League|England|gb-eng;48|EFL Cup|England|cup;140|La Liga|Spain|es;143|Copa del Rey|Spain|cup;135|Serie A|Italy|it;137|Coppa Italia|Italy|cup;78|Bundesliga|Germany|de;81|DFB Pokal|Germany|cup;61|Ligue 1|France|fr;66|Coupe de France|France|cup;1|World Cup|World|cup;4|Euro Championship|World|cup;2|UEFA Champions League|World|cup;3|UEFA Europa League|World|cup;848|UEFA Europa Conference League|World|cup;10|Friendlies|World|cup;88|Eredivisie|Netherlands|nl;90|KNVB Beker|Netherlands|cup;94|Primeira Liga|Portugal|pt;96|Taça de Portugal|Portugal|cup;144|Jupiler Pro League|Belgium|be;147|Belgian Cup|Belgium|cup;203|Süper Lig|Turkey|tr;206|Turkish Cup|Turkey|cup;40|Championship|England|gb-eng;45|FA Cup|England|cup;307|Pro League|Saudi Arabia|sa;301|Pro League|United Arab Emirates|ae;330|Premier League|Kuwait|kw;207|Super League|Switzerland|ch;209|Swiss Cup|Switzerland|cup;218|Bundesliga|Austria|at;220|Austrian Cup|Austria|cup;179|Premiership|Scotland|gb-sct;181|Scottish Cup|Scotland|cup;119|Superliga|Denmark|dk;121|Danish Cup|Denmark|cup;103|Eliteserien|Norway|no;105|Norwegian Cup|Norway|cup;113|Allsvenskan|Sweden|se;115|Svenska Cupen|Sweden|cup;114|Superettan|Sweden|se;106|Ekstraklasa|Poland|pl;108|Polish Cup|Poland|cup;197|Super League 1|Greece|gr;199|Greek Cup|Greece|cup;210|HNL|Croatia|hr;212|Croatian Cup|Croatia|cup;235|Premier League|Russia|ru;286|Super Liga|Serbia|rs;732|Serbian Cup|Serbia|cup;345|Czech Liga|Czech Republic|cz;347|Czech Cup|Czech Republic|cup;333|Premier League|Ukraine|ua;335|Ukrainian Cup|Ukraine|cup;110|Premier League|Wales|gb-wls;112|Welsh Cup|Wales|cup;172|First League|Bulgaria|bg;315|Premijer Liga|Bosnia|ba;342|Premier League|Armenia|am;419|Premyer Liqa|Azerbaijan|az;329|Meistriliiga|Estonia|ee;244|Veikkausliiga|Finland|fi;283|Liga I|Romania|ro;285|Romanian Cup|Romania|cup;394|Super Liga|Moldova|md;365|Virsliga|Latvia|lv;362|A Lyga|Lithuania|lt;389|Premier League|Kazakhstan|kz;116|Premier League|Belarus|by;359|FAI Cup|Ireland|cup;167|Icelandic Cup|Iceland|cup;321|Cyprus Cup|Cyprus|cup;384|Israeli State Cup|Israel|cup;71|Serie A|Brazil|br;399|NPFL|Nigeria|ng;5|UEFA Nations League|World|cup;32|World Cup Qualification (Europe)|World|cup;34|World Cup Qualification (South America)|World|cup;29|World Cup Qualification (Africa)|World|cup;30|World Cup Qualification (Asia)|World|cup;31|World Cup Qualification (CONCACAF)|World|cup;960|Euro Championship Qualification|World|cup;36|AFCON Qualification|World|cup;13|Copa Libertadores|World|cup;11|Copa Sudamericana|World|cup;12|CAF Champions League|World|cup;20|CAF Confederation Cup|World|cup;17|AFC Champions League Elite|World|cup;79|2. Bundesliga|Germany|de;141|Segunda División|Spain|es;136|Serie B|Italy|it;62|Ligue 2|France|fr;41|League One|England|gb-eng;42|League Two|England|gb-eng;46|EFL Trophy|England|cup;89|Eerste Divisie|Netherlands|nl;95|Liga Portugal 2|Portugal|pt;180|Championship|Scotland|gb-sct;80|3. Liga|Germany|de;43|National League|England|gb-eng;271|NB I|Hungary|hu;383|Ligat Ha'al|Israel|il;357|Premier Division|Ireland|ie;332|Super Liga|Slovakia|sk;318|First Division|Cyprus|cy;128|Liga Profesional|Argentina|ar;72|Serie B|Brazil|br;239|Primera A|Colombia|co;262|Liga MX|Mexico|mx;253|Major League Soccer|USA|us;98|J1 League|Japan|jp;292|K League 1|South Korea|kr;233|Premier League|Egypt|eg;288|Premier Soccer League|South Africa|za;242|Liga Pro|Ecuador|ec;281|Primera División|Peru|pe;265|Primera División|Chile|cl;169|Super League|China|cn;186|Ligue 1|Algeria|dz;570|Premier League|Ghana|gh;99|J2 League|Japan|jp;255|USL Championship|USA|us;308|Division 1|Saudi Arabia|sa;276|FKF Premier League|Kenya|ke;111|FAW Championship|Wales|gb-wls;183|League One|Scotland|gb-sct;184|League Two|Scotland|gb-sct;305|Stars League|Qatar|qa;959|Stars Cup|Qatar|cup;525|UEFA Women's Champions League|World|cup;44|Women's Super League|England|gb-eng;142|Liga F|Spain|es;82|Frauen-Bundesliga|Germany|de;254|NWSL|USA|us;64|Première Ligue|France|fr;549|Damallsvenskan|Sweden|se;146|Super League Women|Belgium|be;74|Brasileiro Women|Brazil|br";

export type LeagueVisual = { src: string; alt: string; name: string; country: string };

const BY_ID = new Map<number, LeagueVisual>(
  TABLE.split(";").map((row) => {
    const [id, name, country, flag] = row.split("|");
    const n = Number(id);
    return [n, { src: flag === "cup" ? leagueLogoUrl(n) : `https://media.api-sports.io/flags/${flag}.svg`, alt: name, name, country }];
  }),
);

export function getLeagueVisual(leagueApiId?: number | null): LeagueVisual | null {
  return leagueApiId == null ? null : BY_ID.get(leagueApiId) ?? null;
}
export function isKnownLeague(leagueApiId?: number | null): boolean {
  return leagueApiId != null && BY_ID.has(leagueApiId);
}
export const MAJOR_LEAGUE_IDS = [39, 140, 135, 78, 61, 2, 399] as const;
export function isMajorLeague(leagueApiId?: number | null): boolean {
  return leagueApiId != null && (MAJOR_LEAGUE_IDS as readonly number[]).includes(leagueApiId);
}
export function leagueLogoUrl(id: number): string {
  return `https://media.api-sports.io/football/leagues/${id}.png`;
}
export function teamCrestUrl(teamApiId: number): string {
  return `https://media.api-sports.io/football/teams/${teamApiId}.png`;
}
const NON_LEAGUE_NAMES = new Set(["unknown competition", "unknown league", "n/a", "na", "tbd", "-", "—"]);
export function normalizeLeagueName(name?: string | null): string | null {
  const normalized = name?.trim().replace(/\s+/g, " ") ?? "";
  return !normalized || NON_LEAGUE_NAMES.has(normalized.toLowerCase()) ? null : normalized;
}
