/**
 * A idade do paciente, para a suspeita de catarata. (Thiago, 21/12/2026.)
 *
 * ⛔ FALHA FECHADO. Devolve `undefined` quando não dá para saber, e quem chama
 * TEM de tratar isso como "não é 55+". Inferir idade errado aqui marca um
 * paciente novo numa janela de plano a que ele não tem direito, e quem descobre
 * é a recepção, no balcão, com o paciente na frente.
 *
 * ⛔ "HOJE" VEM DO `dataLocal`, NÃO DE `new Date()` EM UTC. A primeira versão
 * usava `getUTCFullYear/Month/Date`, e Teresina é UTC-3: a data UTC vira às
 * 21:00 LOCAIS — dentro da janela da Lara (18h-22h). Entre 21h e meia-noite de
 * um dia de semana, quem faz aniversário no dia seguinte era contado um ano
 * mais velho, e no caso de borda (54 -> 55) isso é exatamente o erro que esta
 * função documenta como caro: paciente novo numa janela de plano a que não tem
 * direito. O projeto tem cicatriz desta classe (`new Date` ingênuo com a cron
 * certa). Agora há uma resposta só para "que dia é hoje".
 *
 * ⚠️ A triagem JÁ coleta a data de nascimento — é um dos quatro campos
 * obrigatórios (`CAMPOS`, em triagem.ts). Então "perguntar a idade" não precisa
 * de pergunta nova: precisa de alguém LENDO o que já se pergunta. O slot `idade`
 * existia no classificador e não era lido em lugar nenhum do host.
 */

import { dataLocal } from './expediente.js';
import type { Dia } from './feriados.js';

/** Só o que é data de nascimento plausível de paciente vivo. */
const ANO_MIN = 1900;

/** O corte que o Thiago deu: 55 anos ou mais. */
export const IDADE_DE_CATARATA = 55;

/**
 * A data de nascimento como `[ano, mes, dia]`, ou só `[ano]` quando o ano é tudo
 * o que dá para extrair.
 *
 * Aceita `dd/mm/aaaa`, `dd-mm-aaaa`, `aaaa-mm-dd` e um ano de quatro dígitos
 * solto ("nasci em 1962"). ⛔ NÃO aceita ano de dois dígitos: "10/05/60" é
 * ambíguo entre 1960 e 2060, e chutar ali é chutar a idade.
 */
export function nascimentoEm(
  nascimento?: string,
): [number, number, number] | [number] | undefined {
  const t = (nascimento ?? '').trim();
  if (!t) return undefined;
  const iso = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) {
    const a = Number(iso[1]);
    return a >= ANO_MIN ? [a, Number(iso[2]), Number(iso[3])] : undefined;
  }
  const br = t.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (br) {
    const a = Number(br[3]);
    return a >= ANO_MIN ? [a, Number(br[2]), Number(br[1])] : undefined;
  }
  const solto = t.match(/\b(19\d{2}|20\d{2})\b/);
  return solto ? [Number(solto[1])] : undefined;
}

/** A idade DITA pelo paciente ("tenho 62 anos"), se houver. */
function idadeDita(idade?: string): number | undefined {
  const n = Number((idade ?? '').replace(/\D/g, ''));
  return Number.isFinite(n) && n > 0 && n < 120 ? n : undefined;
}

/**
 * A idade em anos: do slot `idade`, ou calculada do nascimento.
 *
 * ⚠️ O slot `idade` VENCE o nascimento quando os dois existem. Quem escreveu
 * "tenho 62 anos" disse a idade; derivá-la da data erraria por até um ano
 * conforme o aniversário já tenha passado, e nesta regra um ano decide (55
 * contra 54).
 *
 * ⚠️ Com a data COMPLETA o cálculo é exato — mês e dia entram. Com só o ano,
 * devolve o limite superior (`ano atual - ano`), que pode estar um ano acima da
 * idade real. Quem decide o corte trata os dois casos de forma diferente; ver
 * `temIdadeDeCatarata`.
 */
export function idadeDe(
  nascimento?: string,
  idade?: string,
  hoje: Dia = dataLocal(),
): number | undefined {
  const dita = idadeDita(idade);
  if (dita !== undefined) return dita;
  const n = nascimentoEm(nascimento);
  if (!n) return undefined;
  const [ano, mes, dia] = hoje;
  let i = ano - n[0];
  if (n.length === 3) {
    const [, mesN, diaN] = n as [number, number, number];
    if (mes < mesN || (mes === mesN && dia < diaN)) i -= 1; // aniversário não veio
  }
  return i > 0 && i < 120 ? i : undefined;
}

/**
 * Tem idade para a suspeita de catarata?
 *
 * ⛔ IDADE DESCONHECIDA DEVOLVE FALSE. Não é 55+; é "não sei", e tratar as duas
 * como a mesma coisa põe paciente novo numa janela de plano a que não tem
 * direito — quem descobre é a recepção, no balcão, com o paciente na frente.
 *
 * ⚠️ Quando só o ano é conhecido, a idade calculada pode estar um ano ACIMA da
 * real, e errar para mais aqui é exatamente o erro caro. Nesse caso o corte
 * exige um ano de folga. Com data completa ou idade dita, o número vale direto.
 */
export function temIdadeDeCatarata(
  nascimento?: string,
  idade?: string,
  hoje: Dia = dataLocal(),
): boolean {
  const dita = idadeDita(idade);
  if (dita !== undefined) return dita >= IDADE_DE_CATARATA;
  const n = nascimentoEm(nascimento);
  if (!n) return false;
  const i = idadeDe(nascimento, undefined, hoje);
  if (i === undefined) return false;
  return n.length === 3 ? i >= IDADE_DE_CATARATA : i >= IDADE_DE_CATARATA + 1;
}
