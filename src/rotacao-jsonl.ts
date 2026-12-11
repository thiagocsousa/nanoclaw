/**
 * Quanto tempo cada jsonl de captura é guardado, por arquivo.
 *
 * ⛔ POR QUE ISTO DEIXOU DE SER UMA CONSTANTE SÓ. A retenção nasceu em
 * 01/10/2026 (commit `87ade4aa`) valendo 48h para tudo, e o comentário dizia
 * o raciocínio inteiro: "guarda 48h — o monitor só olha 12h". Era o número
 * certo naquele dia, porque o único leitor do `atendimento_sla.jsonl` era o
 * `sla_monitor.py`, com `JANELA_HORAS = 12`, e 48h dava 4x de folga.
 *
 * Depois o mesmo arquivo ganhou leitores com horizonte completamente outro, e
 * ninguém voltou aqui:
 *
 *   sla_monitor.py   12 horas
 *   crm_fila.py       7 dias
 *   crm_tabela.py    70 dias E CRESCENDO — é análise de coorte, o horizonte
 *                    longo não é folga, é o produto
 *
 * Medido em 10/12/2026: o arquivo estava com 3.411.519 de 4.194.304 bytes
 * (81% do teto que dispara a poda) e 70 dias de histórico desde 01/10. Na
 * primeira vez que cruzasse o teto, `rotateJsonl` cortaria para 48 HORAS e
 * reescreveria NO LUGAR — o CRM perderia os 70 dias, de forma irrecuperável, e
 * o log só diria "Rotated capture jsonl". Não era risco teórico: faltavam
 * semanas.
 *
 * ⚠️ E NÃO BASTAVA SUBIR A GLOBAL, que foi minha primeira ideia. Três arquivos
 * passam pela rotação e dois deles são log de DEDUPLICAÇÃO — `bot_sent` e
 * `dm_enviadas` existem para reconhecer o eco da própria mensagem, que chega
 * no mesmo segundo. Guardar isso por um ano seria desperdício, e subir o teto
 * de bytes junto seria pior: o teto é o GATILHO da poda, então um teto alto
 * num arquivo pequeno significa que ele nunca poda e cresce para sempre. Por
 * isso a política traz os dois números juntos, por arquivo.
 *
 * Custo medido antes de decidir: ~48 KB/dia no SLA (3.411.519 B / 70 dias), ou
 * ~18 MB/ano. A VM tinha 4,3 GB livres, e os devoradores de disco de verdade
 * eram `whatsapp_alerta-invest` com 586 MB e `whatsapp_main` com 180 MB. A
 * medição importa porque disco cheio já deixou o bot surdo uma vez — conferir
 * era o único jeito honesto de dizer que 18 MB/ano não é problema.
 */

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;
const MB = 1024 * 1024;

export interface PoliticaDeRotacao {
  /** Até onde para trás as linhas sobrevivem a uma poda. */
  retencaoMs: number;
  /**
   * Tamanho a partir do qual vale reescrever o arquivo.
   *
   * ⚠️ É GATILHO, não limite: abaixo dele nada é podado. Serve para não
   * reescrever megabytes a cada 200 mensagens, de forma síncrona, no loop de
   * eventos que atende todas as conversas.
   */
  tetoBytes: number;
}

/**
 * O padrão continua sendo o de 01/10: 48h, 4 MB. É o certo para log de
 * deduplicação, que é a maioria.
 */
export const ROTACAO_PADRAO: PoliticaDeRotacao = {
  retencaoMs: 48 * HORA_MS,
  tetoBytes: 4 * MB,
};

/** Exceções, por nome de arquivo. */
const POR_ARQUIVO: Record<string, PoliticaDeRotacao> = {
  // A linha do tempo do atendimento: base do SLA, do CRM e da fila viva.
  // 400 dias cobre o leitor mais longo (coorte ano a ano) com margem, e o
  // gatilho de 64 MB evita reescrever o arquivo inteiro sem necessidade — a
  // ~48 KB/dia, 64 MB são mais de três anos.
  'atendimento_sla.jsonl': { retencaoMs: 400 * DIA_MS, tetoBytes: 64 * MB },
  // ⛔ ENTROU EM 11/12/2026 porque passou a ter leitor de horizonte longo: o
  // resumo semanal (`resumo_semanal.py`) classifica o que cada pipeline
  // mandou a partir do `preview` daqui, e compara semana contra semana.
  //
  // ⚠️ Hoje a poda de 48h NUNCA dispararia neste arquivo — ele tem ~109 KB e
  // levaria décadas para cruzar os 4 MB do gatilho. Mas "nunca dispara" por
  // coincidência de tamanho é exatamente o que eu disse ser inaceitável no
  // `atendimento_sla.jsonl`, e seria incoerente aceitar aqui: a retenção tem
  // de declarar a intenção, não depender de o arquivo ser pequeno.
  'atendimento_dm_enviadas.jsonl': {
    retencaoMs: 400 * DIA_MS,
    tetoBytes: 64 * MB,
  },
};

/** A política deste arquivo. Sem entrada própria, vale o padrão. */
export function politicaDeRotacao(arquivo: string): PoliticaDeRotacao {
  return POR_ARQUIVO[arquivo] ?? ROTACAO_PADRAO;
}
