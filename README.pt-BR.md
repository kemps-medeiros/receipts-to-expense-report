# Recibos encaminhados por e-mail viram relatório de despesas no Google Sheets, com 0 erros silenciosos em 30 documentos de teste

[English](README.md) · [vídeo de 70 s em português](assets/demo.pt-BR.mp4) · [screenshots](assets/)

![Demo: um recibo encaminhado vira linhas no Google Sheets, e um campo de baixa confiança vai para Review com o motivo](assets/demo.gif)

## O problema

Depois de cada viagem, alguém redigita cada recibo e nota numa planilha, e outra pessoa ainda confere linha por linha. Automatizar é fácil; confiar é que é difícil, porque um erro de extração que ninguém percebe é pior do que digitar.

## Resultados

Medidos em 30 documentos sintéticos (6 deles difíceis de propósito, 240 campos no total) com **Claude Opus 5.5**, effort medium, limiar de confiança **0,80**, em 11/12/2026. Fonte: [`eval/results/2026-12-11-claude-opus-5-5.json`](eval/results/2026-12-11-claude-opus-5-5.json). Para reproduzir: `npm run eval`.

| Métrica | Resultado |
| --- | --- |
| Campos corretos sem correção | 240 / 240 (100%) |
| Erros silenciosos (campo errado, score alto, não foi para revisão) | 0 |
| Documentos enviados para revisão | 6 / 30 (20%): 5 dos 6 casos difíceis, mais 1 documento limpo com score baixo em `tax` |
| Tempo médio por documento | 2,62 s |
| Custo médio por documento | US$ 0,01592 (US$ 4 / 20 por milhão de tokens de entrada / saída, conferido em 11/2026) |

## Como funciona

1. **Entrada** (n8n, a cada minuto): lê as mensagens do Gmail com anexo; o código da viagem vem do assunto.
2. **Extração**: o Claude lê cada imagem ou PDF e devolve 8 campos (data, estabelecimento, categoria, subtotal, imposto, total, forma de pagamento, número do documento), cada um com um score de confiança.
3. **Regras**: verificações determinísticas baixam o score e registram o motivo: subtotal + imposto ≠ total, data fora da viagem, possível duplicata, campo ausente ou inválido.
4. **Roteamento**: documento limpo vai direto para *Expense report*; o que fica abaixo do limiar vai para *Review*, com o campo destacado e o motivo. Uma leitura que falha também cai em Review, nunca some.
5. **Aprovação**: marque *Approved* em Review e, em até um minuto, a linha corrigida passa para *Expense report*.

## Limitações

- O limiar e a regra de `tax` vazio foram calibrados nestes 30 documentos; os documentos de um cliente precisam de nova calibração.
- Estabelecimento ambíguo (nome fantasia diferente da razão social): o modelo lê o nome certo, mas não baixa o score, e o documento não passa pela revisão (1 dos 6 casos difíceis).
- Total apagado: o score ficou em 0,75 numa execução e em 0,80 (o limiar) em outra, então às vezes vai direto para o relatório.
- Só USD; imagens e PDFs limpos em inglês, sem foto amassada nem manuscrito; o Gmail é a única entrada.
- Sem política de despesas, aprovação do gestor, ERP ou integração com cartão; um usuário só, sem login; roda local, sem deploy.

## Como rodar

Precisa de Docker e Node 26+, mais uma configuração única do Google ([SETUP-google.md](SETUP-google.md), em inglês).

```bash
cp .env.example .env    # preencha a chave do Claude, o ID da planilha, o cliente OAuth e o token do webhook
docker compose up -d    # n8n + Postgres
npm run setup           # credenciais e workflows; mostra os links para conectar o Google no n8n
```

Todos os dados são sintéticos: nenhum recibo, empresa ou pessoa real. Licença MIT.
