import { semAcento } from './vagas.js';

/**
 * De qual CAMPANHA o paciente veio, pela frase pré-preenchida da abertura.
 *
 * ⛔ POR QUE ISTO EXISTE, medido em 21/12/2026. A frase da campanha de catarata
 * — "Gostaria de avaliar as possibilidades de independência dos óculos" — NÃO
 * registrava como necessidade cirúrgica:
 *
 * | frase | cirúrgica | desconto | perfil de agenda |
 * |---|---|---|---|
 * | catarata ("independência dos óculos") | false | false | `particular` |
 * | refrativa ("cirurgia refrativa") | true | true | `particular-cirurgia` |
 *
 * Ou seja: todo lead da campanha de catarata caía na fila de ROTINA, sem o
 * desconto de plano não atendido — o oposto do que uma campanha de cirurgia
 * quer. A refrativa funcionava por acidente, porque a palavra "refrativa" está
 * escrita na frase.
 *
 * ⛔ E O CONSERTO NÃO É ALARGAR O `VOCABULARIO_REFRATIVO`. O docstring dele
 * registra que "óculos" solto foi REMOVIDO em 18/10/2026, porque "preciso trocar
 * o grau do óculos" é rotina e estava recebendo desconto. Alargar por ali
 * reabriria aquele buraco para consertar este.
 *
 * A frase da campanha é um texto CONHECIDO, não linguagem livre: ela vem do
 * `wa.me/...?text=`, escrita por nós. Então o casamento é exato por desenho, e
 * fica no HOST — que é onde as coisas determinísticas moram nesta arquitetura.
 * Mesma forma do `respostaDoMenu`, que já traduz "1" em necessidade.
 *
 * ⚠️ POR PREFIXO, NÃO PELA FRASE INTEIRA. O texto pré-preenchido é EDITÁVEL, e
 * quatro pessoas já editaram antes de enviar (achado de 10/12/2026, registrado
 * em `crm_origem.py`). Casamento exato perderia justamente quem demonstrou mais
 * intenção. Os prefixos são os MESMOS daquele arquivo — ver
 * `campanhas-copias.test.ts`, que falha se as duas tabelas divergirem.
 *
 * ⚠️ As duas frases começam igual ("Olá! Gostaria de a..."), e os prefixos
 * divergem só no verbo: `agendar` contra `avaliar`. Encurtar qualquer um dos
 * dois manda uma campanha para o balde da outra.
 */
export interface Campanha {
  /** O trecho que o remetente não tem motivo para digitar à mão. */
  readonly prefixo: string;
  /** O que isto significa como necessidade, no vocabulário do host. */
  readonly necessidade: string;
  /** O mesmo rótulo do relatório de origem, para o log casar com a planilha. */
  readonly rotulo: string;
}

export const CAMPANHAS: readonly Campanha[] = [
  {
    prefixo: 'Olá! Gostaria de agendar uma avaliação para cirurgia refrativa',
    necessidade: 'cirurgia refrativa',
    rotulo: 'post: cirurgia refrativa (14/12)',
  },
  {
    prefixo: 'Olá! Gostaria de avaliar as possibilidades de independência',
    // ⚠️ CATARATA, não refrativa, e é contraintuitivo: "independência dos
    // óculos após os 40" soa refrativo. É presbiopia/catarata, e quem decidiu
    // foi o Thiago, que fez a colocação (21/12/2026). O valor tem de conter
    // "catarata" para `necessidadeCirurgica` dar true sem casar com o
    // vocabulário REFRATIVO — são duas filas diferentes.
    necessidade: 'cirurgia de catarata',
    rotulo: 'post: independência dos óculos após os 40 (14/12)',
  },

  // ⛔ O SITE (marinacostaoftalmo.com.br), lido em 21/12/2026. Só as que DIZEM
  // o que a pessoa quer entram aqui — as genéricas ficam só no relatório de
  // origem, porque injetar necessidade que a frase não declara é adivinhar.
  {
    prefixo:
      'Olá! Conheci a Dra. Marina pelo site e gostaria de agendar uma avaliação para pterígio',
    // Pterígio é cirúrgico e NÃO é catarata: vai para `particular-cirurgia` ou
    // `unimed-cirurgia`, sem a janela de 7 dias. `ehCirurgico` já o reconhece —
    // foi acrescentado lá em 24/10/2026, quando "carnosidade no olho" não
    // recebia o desconto nem a pergunta da cidade.
    necessidade: 'pterígio',
    rotulo: 'site: home, pterígio',
  },
  {
    prefixo:
      'Olá! Conheci a Dra. Marina pelo site e gostaria de agendar uma consulta oftalmológica',
    // ⚠️ Declara ROTINA, e isso também vale injetar: poupa a pergunta "cirurgia
    // ou rotina?" de quem já respondeu clicando. Desde 21/12/2026 rotina é
    // particular para paciente novo, qualquer que seja o plano.
    necessidade: 'consulta de rotina',
    rotulo: 'site: home, consulta',
  },
  {
    prefixo:
      'Olá, vim pelo site e gostaria de agendar uma avaliação de catarata',
    necessidade: 'cirurgia de catarata',
    rotulo: 'site: página catarata',
  },

  // ⛔ FICARAM DE FORA, e cada uma por um motivo diferente:
  //
  // • "...informações sobre os tratamentos para vista cansada" — presbiopia não
  //   diz o desfecho. Pode virar óculos, lente intraocular ou cirurgia, e quem
  //   decide é a avaliação. Mandar para a fila cirúrgica quem talvez só precise
  //   de óculos é o erro que o `VOCABULARIO_REFRATIVO` já pagou em 18/10/2026,
  //   quando "óculos" solto dava desconto a quem queria receita nova.
  //
  // • "Conheci a Dra. Marina Costa pelo site e gostaria de agendar uma
  //   avaliação." e "vim pelo site e gostaria de agendar uma avaliação." — não
  //   dizem QUAL avaliação. A segunda é da página de REFRATIVA, onde a intenção
  //   mais importaria, e mesmo assim o texto é genérico. Conserto é no site.
];

/**
 * Minúsculas e sem acento, para o prefixo não depender de como foi digitado.
 *
 * ⚠️ Reusa `semAcento` (vagas.ts) em vez de repetir o `normalize('NFD')`: era a
 * TERCEIRA cópia do mesmo transform no host — a segunda é privada em
 * `dia-pedido.ts`. O que esta acrescenta é só o colapso de espaço em branco.
 *
 * ⛔ NÃO confundir com o `normaliza` do `crm_origem.py`: aquele PRESERVA acento
 * e caixa de propósito, então não é a mesma função noutra linguagem.
 */
function normaliza(s: string): string {
  return semAcento(s).replace(/\s+/g, ' ').trim();
}

/**
 * Os prefixos já normalizados, uma vez só no import.
 *
 * ⚠️ `campanhaDaAbertura` roda em todo turno e normalizava as constantes a cada
 * chamada: 5,78 µs contra 0,54 µs, medido. Não é muito, mas é 10x num valor que
 * nunca muda.
 */
const PREFIXOS = CAMPANHAS.map((c) => normaliza(c.prefixo));

/**
 * A campanha de onde veio esta mensagem, ou `null`.
 *
 * ⚠️ Devolve `null` para qualquer outra abertura, e isso é o pedido: *"pode
 * deixar aberta pra outras aberturas"* (Thiago, 21/12/2026). Não é um filtro de
 * quem a Lara atende — é só o que ela JÁ SABE sobre quem chegou.
 */
export function campanhaDaAbertura(texto: string): Campanha | null {
  const t = normaliza(texto);
  if (!t) return null;
  return CAMPANHAS.find((_, i) => t.startsWith(PREFIXOS[i])) ?? null;
}
