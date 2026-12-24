/**
 * Calendário de dia útil da clínica, para o host.
 *
 * ⛔ TERCEIRA CÓPIA DA MESMA TABELA, e isso é deliberado — com teste cobrando.
 *
 * As outras duas são Python e vivem em pastas de grupo DIFERENTES
 * (`whatsapp_marina/scripts/janela_envio.py` e
 * `whatsapp_atendimento-dra-marina/scripts/lembrete_coletar.py`). Elas não
 * podem virar uma só porque o container monta apenas `/workspace/group`: um
 * módulo comum na raiz do repo não é alcançável de dentro do container. É a
 * mesma razão pela qual `cnn.py` e `clinica.py` são copiados por pasta — ver
 * o docstring deles.
 *
 * O host é diferente: roda fora do container e poderia ler qualquer arquivo.
 * Mas ler o `.py` em tempo de execução para extrair datas por regex seria pior
 * que copiar — acopla o host ao formato de um script de grupo. Então aqui é a
 * CÓPIA CANÔNICA, e `feriados-copias.test.ts` falha se alguma das duas em
 * Python divergir desta.
 *
 * ⚠️ As datas foram GERADAS da tabela Python, não digitadas. Conferido em
 * 21/12/2026: as duas cópias Python concordavam entre si (26 datas cada, zero
 * diferença), e nada no projeto cobrava isso — a divergência era questão de
 * tempo, e a terceira cópia seria o gatilho.
 *
 * ⚠️ NACIONAL + LOCAL A PARTIR DE 2027. Até 22/12/2026 era só nacional, pela
 * decisão do Thiago em 21/12 ("nacionais agora, locais depois"); em 23/12 ele
 * pediu os locais, e as três datas de 2027 entraram. **2026 continua só com os
 * nacionais**, porque as locais daquele ano já tinham passado — então não
 * procure 16/08/2026 aqui.
 *
 * ⚠️ O QUE AINDA NÃO ESTÁ COBERTO: ponto facultativo. Carnaval e Quarta-feira
 * de Cinzas são facultativos, não feriados — a segunda e a terça de Carnaval
 * estão na lista porque a clínica para, a Cinzas não está. Se a clínica
 * resolver parar em algum outro facultativo, a data tem de ser posta à mão.
 *
 * Para acrescentar, basta pôr a data aqui e nas duas cópias Python — o teste
 * aponta qual falta.
 */

/** `YYYY-MM-DD` na hora da clínica. Nacional, fixo + móvel, 2026–2027. */
export const FERIADOS: ReadonlySet<string> = new Set([
  // 2026 — Páscoa: 5/abr
  '2026-01-01',
  '2026-02-16',
  '2026-02-17',
  '2026-04-03',
  '2026-04-21',
  '2026-05-01',
  '2026-06-04',
  '2026-09-07',
  '2026-10-12',
  '2026-11-02',
  '2026-11-15',
  '2026-11-20',
  '2026-12-25',
  // ⬇️ RECESSO DE FIM DE ANO, 24/12/2026 a 03/01/2027. A clínica NÃO trabalha,
  // confirmado pelo Thiago em 24/12/2026 — e antes disso pela própria CnN, que
  // responde "não há consultório neste dia" para 24, 29, 30 e 31/12 e só volta
  // a ter vaga em 04/01.
  //
  // ⛔ ISTO NÃO É FERIADO, e é por isso que escapou. Em 23/12 eu acrescentei os
  // feriados locais de 2027 e ainda assim a Lara tratou a véspera de Natal como
  // dia útil: prometeu a pacientes que "a recepção resolve isso amanhã, a
  // partir das 7h30" na noite de 23/12. A recepção só volta dia 4. As
  // mensagens já tinham saído quando o Thiago percebeu.
  //
  // ⚠️ 26/12 e 02/01 são SÁBADO, e entram por isso: `ehDiaUtil` já os excluiria,
  // mas `janelaDaLara` tem turno de sábado (08h–12h) e sem a data aqui ela
  // abriria.
  //
  // ⚠️ E ISTO VENCE TODO ANO. Recesso é decisão da clínica, não data de
  // calendário — não dá para derivar. Ver a nota sobre o conserto durável no
  // fim deste arquivo.
  '2026-12-24',
  '2026-12-26',
  '2026-12-27',
  '2026-12-28',
  '2026-12-29',
  '2026-12-30',
  '2026-12-31',
  '2027-01-02',
  '2027-01-03',
  // 2027 — Páscoa: 28/mar
  '2027-01-01',
  '2027-02-08',
  '2027-02-09',
  '2027-03-26',
  '2027-04-21',
  '2027-05-01',
  '2027-05-27',
  '2027-09-07',
  '2027-10-12',
  '2027-11-02',
  '2027-11-15',
  '2027-11-20',
  '2027-12-25',
  // ⬇️ LOCAIS, acrescentados em 23/12/2026 a pedido do Thiago ("inclua os
  // feriados estaduais e de Teresina em 2027"). Só 2027: as datas locais de
  // 2026 já passaram quando isto foi escrito.
  //
  // Conferido em duas fontes independentes (Decreto estadual nº 24.884 via
  // imprensa local, e queroferiado.com.br/feriados/piaui/teresina), que
  // concordam. Corpus Christi (27/05) é municipal em Teresina E nacional,
  // então já estava acima. Carnaval é PONTO FACULTATIVO, não feriado, e por
  // isso 08 e 09/02 entram como nacionais mas 10/02 (Cinzas) não entra.
  //
  // ⚠️ E A CLÍNICA FECHA NOS TRÊS, confirmado pelo Thiago em 23/12/2026. Isso
  // é o que importa aqui, não a lei: esta tabela não decide se EXISTE VAGA —
  // quem decide é a CnN, que já desconta feriado e bloqueio pontual por dia
  // (ver `iclinic_vagas.py`, que removeu a tabela local de dias da semana por
  // esse motivo). O que esta tabela decide é se a LARA LIGA naquela noite e o
  // que ela promete sobre o retorno da RECEPÇÃO. Logo, uma data aqui que a
  // clínica na verdade abre faz a Lara anunciar fechado num dia aberto — o
  // erro inverso do que o comentário antigo alertava, e por isso a pergunta
  // foi feita antes de deixar as três.
  '2027-08-16', // Aniversário de Teresina       — municipal
  '2027-10-19', // Dia do Piauí                  — estadual
  '2027-12-08', // Nossa Senhora da Conceição    — municipal
]);

/**
 * O último ano coberto pela tabela.
 *
 * ⛔ Existe porque tabela de feriado VENCE, e o vencimento é silencioso: em
 * 2028 todo dia vira dia útil e a Lara passa a atender no Natal prometendo
 * recepção no dia 26. Quem olha o código não vê nada errado — a lista está
 * lá, só não tem o ano. `feriados-copias.test.ts` falha quando o fim do
 * horizonte chega perto, para o aviso vir antes e não depois.
 */
export const ULTIMO_ANO_COBERTO = 2027;

export type Dia = readonly [ano: number, mes: number, dia: number];

const iso = ([a, m, d]: Dia): string =>
  `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/**
 * As datas de `FERIADOS` que são RECESSO DA CLÍNICA, não feriado de calendário.
 *
 * ⛔ A distinção nasceu em 24/12/2026, horas depois de o recesso entrar, porque
 * as duas coisas brigavam:
 *
 * | pergunta | o recesso conta? |
 * |---|---|
 * | quando a recepção volta? (`ehDiaUtil`) | **sim** — senão a Lara promete "amanhã" e a recepção só vem dia 4 |
 * | a Lara abre turno? (`janelaDaLara`) | **não** — recesso não é motivo para ela calar |
 *
 * Com o recesso valendo para os dois, a Lara ficou desligada 11 dias — e o
 * Thiago queria justamente **simular** nessa janela, antes da observação em
 * janeiro e da produção em fevereiro. O recesso teria comido o período de
 * simulação inteiro.
 *
 * ⚠️ É um SUBCONJUNTO de `FERIADOS`, não uma tabela paralela: as três cópias
 * (host + 2 Python) continuam idênticas, porque Python só precisa de "é dia
 * útil?" e isso não muda. A distinção existe só onde ela importa.
 */
export const RECESSOS: ReadonlySet<string> = new Set([
  '2026-12-24',
  '2026-12-26',
  '2026-12-27',
  '2026-12-28',
  '2026-12-29',
  '2026-12-30',
  '2026-12-31',
  '2027-01-02',
  '2027-01-03',
]);

/** A data é recesso da clínica (e não feriado de calendário)? */
export function ehRecesso(d: Dia): boolean {
  return RECESSOS.has(iso(d));
}

export function ehFeriado(d: Dia): boolean {
  return FERIADOS.has(iso(d));
}

/**
 * Dia da semana (0=domingo) de uma data civil, sem passar por fuso.
 *
 * ⚠️ `Date.UTC` de propósito: a entrada já É a data local da clínica, resolvida
 * por `dataLocal`. Construir com `new Date(a, m-1, d)` usaria o fuso da VM, que
 * é UTC, e viraria o dia da semana errado perto da meia-noite.
 */
function diaDaSemana(d: Dia): number {
  return new Date(Date.UTC(d[0], d[1] - 1, d[2])).getUTCDay();
}

/** Segunda a sexta e não é feriado. */
export function ehDiaUtil(d: Dia): boolean {
  const s = diaDaSemana(d);
  return s >= 1 && s <= 5 && !ehFeriado(d);
}

function maisUmDia(d: Dia): Dia {
  const x = new Date(Date.UTC(d[0], d[1] - 1, d[2] + 1));
  return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()];
}

/**
 * O próximo dia útil DEPOIS de `d` (nunca o próprio `d`).
 *
 * ⚠️ O limite de 14 voltas não é defensivo à toa: sem ele, uma tabela de
 * feriado mal editada (um ano inteiro marcado, por exemplo) daria laço
 * infinito dentro do caminho que responde a paciente. Estourar devolve o dia
 * seguinte, que é errado mas finito — e o texto que sai ("amanhã") é o menos
 * danoso dos erros possíveis aqui.
 */
export function proximoDiaUtil(d: Dia): Dia {
  let p = maisUmDia(d);
  for (let i = 0; i < 14 && !ehDiaUtil(p); i++) p = maisUmDia(p);
  return p;
}

const NOME_DO_DIA = [
  'domingo',
  'segunda',
  'terça',
  'quarta',
  'quinta',
  'sexta',
  'sábado',
] as const;

/**
 * Como dizer a um paciente quando a recepção volta, a partir de hoje.
 *
 * Pedido do Thiago em 21/12/2026: *"se nao souber responder, informar que
 * amanhã, ou na segunda, ou no proximo dia útil depois do feriado, vai
 * conseguir resolver."* As três formas são o MESMO cálculo visto de ângulos
 * diferentes, então são uma função só.
 *
 * ⛔ A frase fala do turno HUMANO, não da janela da Lara. Quem responde "a
 * partir das 7h30" é a recepção; a Lara só está dizendo quando isso acontece.
 * Misturar os dois faria a Lara prometer a própria volta, que é às 18h.
 */
export function quandoARecepcaoVolta(hoje: Dia): string {
  const alvo = proximoDiaUtil(hoje);
  const dif =
    (Date.UTC(alvo[0], alvo[1] - 1, alvo[2]) -
      Date.UTC(hoje[0], hoje[1] - 1, hoje[2])) /
    86400000;

  if (dif === 1) return 'amanhã';

  // Pulou mais que o fim de semana: houve feriado no caminho, e dizer só o nome
  // do dia deixaria o paciente achando que erramos a conta.
  //
  // ⚠️ Sem `dif > 1`: `proximoDiaUtil` sempre devolve dia estritamente depois,
  // então `dif >= 1`, e o caso `=== 1` já retornou na linha acima.
  const porFeriado = !(diaDaSemana(hoje) >= 5 && diaDaSemana(alvo) === 1);
  if (porFeriado)
    return `na ${NOME_DO_DIA[diaDaSemana(alvo)]}, depois do feriado`;
  return `na ${NOME_DO_DIA[diaDaSemana(alvo)]}`;
}
