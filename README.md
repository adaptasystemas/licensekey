# Módulo de licenciamento mensal

Controla a licença mensal de lojas que usam o sistema: chave por loja, período de teste, carência, modo "somente consulta" e cobrança por Pix (Mercado Pago) com renovação automática.

## Pastas
- `servidor/` — vai no projeto Supabase **central do fornecedor**: `supabase-licencas.sql` (tabelas) e a função `licenca` (Verify JWT desligado).
- `painel/` — página do fornecedor: lojas, vencimentos, cobrança, bloqueio, cortesia, planos.
- `cliente/lic-client.js` — bloco que fica dentro de cada app (Sistema, PDV, Catálogo), entre `/*LIC-BEGIN` e `/*LIC-END*/`. Ligue definindo `LIC_URL` (e `LIC_PUB`); `LIC_OBRIG=true` na versão vendida. `LIC.tem('fiscal')` diz se o plano da loja libera um recurso.
- `loja/supabase-v51.sql` — roda no banco de **cada loja** (guarda chave e resposta assinada).

## Instalação
1. Projeto Supabase novo (central) > SQL Editor > rodar `servidor/supabase-licencas.sql`.
2. Criar a Edge Function `licenca` com `servidor/supabase/functions/licenca/index.ts`, **Verify JWT desligado**.
3. Segredos da função: `LIC_ADMIN_EMAILS` (e-mails dos administradores), `MP_ACCESS_TOKEN` (Mercado Pago) e, opcional, `MP_PAYER_EMAIL`. Nunca versionar segredos.
4. No Mercado Pago, webhook: `https://SEU-PROJETO.supabase.co/functions/v1/licenca?hook=1`.
5. Authentication: criar o usuário administrador (mesmo e-mail do passo 3).
6. Publicar `painel/` (GitHub Pages ou outro), informar URL do projeto e chave **anon**; "Servidor" mostra a chave pública e a URL da função.
7. Nos apps: preencher `LIC_URL` e `LIC_PUB`; rodar `loja/supabase-v51.sql` no banco da loja.
8. No painel, criar a loja e colar a chave em Empresa > Licença do Sistema.

## Regras padrão (editáveis em Planos)
Teste 14 dias, carência 5 dias, depois somente consulta (não registra venda nem emite nota; recebimento de parcelas continua). Funciona até 10 dias sem internet. Fatura Pix gerada 7 dias antes do vencimento.

## Recursos por plano (desde a 1.6.0)
Em **Planos**, cada plano tem "Recursos liberados": Sistema de gestão (`gestao`), PDV (`pdv`), Recebimento de parcelas (`parcelas`), Catálogo online (`catalogo`), Emissão fiscal (`fiscal`) e App online (`app_online`). O padrão é **"Sem restrição (todos liberados)"**: enquanto estiver assim, nada é bloqueado (igual a antes). A lista do plano vai dentro da resposta assinada que o sistema da loja recebe (campo `rec`; sem `rec` = sem restrição).

No sistema (bloco `cliente/lic-client.js`):
```js
LIC.tem('fiscal')        // true se o plano libera (ou se o plano não restringe / token antigo)
LIC.plano()              // nome do plano atual, ex.: "Essencial"
if (!LIC.exige('fiscal', 'Emitir nota', 'Premium') || !LIC.guard('emitir nota')) return;
// exige(): fora do plano abre a janela da licença com "… não faz parte do plano Essencial. Disponível no plano Premium."
// guard(): continua cuidando de vencida/bloqueada (somente consulta). Use os dois.
```
Sem internet vale o último token válido guardado, como o resto da licença. Sistemas com o bloco antigo continuam funcionando e não bloqueiam nada.

## Segurança
A resposta do servidor é assinada (ECDSA P-256); a chave privada fica só no servidor. Token de outra loja ou alterado é rejeitado.

## Teste real do Pix (fazer antes de vender)
1. No painel, a loja de teste deve ter um e-mail que **não** seja o da conta do Mercado Pago (o MP recusa "pagar a si mesmo"). Se a loja não tiver e-mail, defina `MP_PAYER_EMAIL` com outro e-mail.
2. No app da loja: Licença > **Pagar mensalidade (Pix)**. Pague pelo app de **outro banco** (não pela mesma conta do Mercado Pago que recebe).
3. Em até 1 minuto o app deve mostrar "Pagamento confirmado" e o painel, em Atividade, "pagou … válida até …" (vencimento + 1 mês).
4. Se não renovar: no painel, abra a loja > **Ver Pix** > **Conferir pagamento** (busca no MP na hora). Se aí renovar, o webhook não está chegando: confira a URL `…/licenca?hook=1` no Mercado Pago e o Verify JWT desligado.

## Mudanças
- **06/12/2026 — painel 1.6.1:** a janela Atualizações passa a guardar por 3 horas o resultado da consulta ao GitHub (só 60 consultas por hora por internet são permitidas, e a rede da loja é compartilhada). Se o GitHub limitar, mostra um aviso calmo e só tenta de novo depois de 1 hora. O app do Windows se atualiza sozinho de qualquer forma. Só painel.
- **06/12/2026 — função licenca + painel 1.6.0 + lic-client.js: recursos liberados por plano.** Em **Planos**, cada plano (e o plano novo) ganhou a seção **Recursos liberados** com caixinhas (Sistema de gestão, PDV, Recebimento de parcelas, Catálogo online, Emissão fiscal, App online) e a opção **"Sem restrição (todos liberados)"**, que é o padrão. As sugestões já marcam: Essencial = Catálogo; Profissional = Gestão, PDV, Parcelas e Catálogo; Premium = todos (inclui Fiscal e App online). O cartão do plano, o cadastro da loja e a tela da loja mostram o resumo; a planilha do Exportar ganhou a coluna "Recursos liberados". A resposta assinada que o sistema da loja recebe passa a levar o nome do plano e, só quando o plano restringe, a lista de recursos (`rec`); sistemas com o bloco antigo continuam aceitando a resposta. No bloco `cliente/lic-client.js`: `LIC.tem('fiscal')`, `LIC.exige(...)` e `LIC.plano()` (veja "Recursos por plano" acima); copie o bloco novo para o Sistema/PDV/Catálogo **quando for usar** o bloqueio. **Nada muda para quem já usa:** todos os planos atuais ficam em "Sem restrição" (coluna vazia/NULL) e nada é bloqueado até você desmarcar essa opção num plano. **Ordem para publicar:** (1) rodar no SQL Editor do Supabase central `alter table lic_plans add column if not exists recursos text[];` (2) publicar a função `licenca` (3) mesclar o PR do painel. Se a coluna ainda não existir, o plano é salvo e o painel avisa (o plano continua sem restrição).
- **06/12/2026 — painel 1.5.9:** quando a janela Atualizações não consegue consultar o GitHub, agora mostra o **detalhe do motivo** (para diagnosticar). Só painel.
- **06/12/2026 — app do Windows 1.0.5 + painel 1.5.8:** o motor do app (Electron) foi de 33.2.1 (sem suporte) para **45.6.1** (suportado até abr/2027); `main.js` ficou compatível com a assinatura nova do evento de navegação. A janela Atualizações do painel passa a mostrar a versão do Electron. Para publicar: aba **Actions → Instalador AdaptaSys Painel (Windows) → Run workflow**; os computadores com o app 1.0.4 baixam a 1.0.5 sozinhos e pedem para reiniciar.
- **06/12/2026 — painel 1.5.7:** o rodapé mostra a versão do painel e a do app do Windows, com o botão **Atualizações**: verifica se há painel novo (botão "Atualizar agora") e se há versão nova do app no GitHub Releases (aviso e link do instalador; o app já baixa sozinho). Verifica ao abrir e a cada 30 min; quando há novidade o rodapé avisa em laranja. Só painel.
- **06/12/2026 — painel 1.5.6:** a linha com a versão do painel agora fica **fixa no rodapé da janela** e sempre visível, sem precisar rolar a página. Só painel.
- **06/12/2026 — painel 1.5.5:** ícones desenhados no próprio painel (iguais em qualquer computador, no lugar dos emojis) e botão **Exportar**: baixa uma planilha (`adaptasys-lojas-AAAA-MM-DD.csv`, abre no Excel) com todas as lojas e planos, como cópia de segurança. A planilha contém as chaves de licença: guardar em local seguro. Só painel, sem SQL nem função.
- **05/12/2026 — painel 1.5.4:** visual da tela principal: botões com ícone e "Nova loja" em destaque, botão de som com 🔔/🔕, cartões de resumo clicáveis (clique em "Vencidas", por exemplo, filtra a lista; clique de novo limpa), lojas com faixa de cor pela situação, plano em etiqueta e botão "Abrir ›". Só painel, nada muda no servidor.
- **05/12/2026 — função licenca + painel 1.5.3:** cada plano agora tem o texto **"o que o plano oferece"** (um item por linha; linha começando com `*` aparece em destaque). Aparece na tela de Planos e, ao escolher o plano no cadastro da loja. As sugestões Essencial/Profissional/Premium já trazem textos prontos e o Premium destaca **Emissão fiscal (nota fiscal)**. É só informativo: o app ainda não bloqueia recursos por plano. **Ordem para publicar:** (1) rodar no SQL Editor do Supabase `alter table lic_plans add column if not exists descricao text;` (2) publicar a função `licenca` (3) mesclar o PR do painel. Se a coluna ainda não existir, o plano é salvo e o painel avisa.
- **05/12/2026 — painel 1.5.2:** tela de **Planos** refeita e corrigida. O botão "+ Novo plano" e o "Dar cortesia (dias)" usavam `prompt()`, que o app do Windows não mostra (nada acontecia); agora usam formulário/janelinha do próprio painel. A tela mostra quantas lojas usam cada plano, prazos explicados (teste, carência, dias sem internet), sugestões de nome e preço (Essencial, Profissional, Premium) e aceita preço digitado como `89,99`, `89.99` ou `R$ 89,99` (preço inválido não é mais gravado como R$ 0). Só painel: não precisa publicar a função.
- **05/12/2026 — função licenca + painel 1.5.1:** botão **Buscar** ao lado do CNPJ no cadastro da loja: consulta as bases públicas (BrasilAPI e, de reserva, CNPJ.ws; sem chave, sem custo) e preenche nome, WhatsApp e e-mail **só se estiverem vazios**, mostrando razão social, cidade e situação cadastral (em vermelho se não estiver ativa). Aceita o **CNPJ alfanumérico** (letras, desde 31/07/2026): validação dos dígitos nos dois formatos e gravação como texto de 14 caracteres (antes o servidor apagava as letras). A busca da lista também acha CNPJ digitado com pontos. Sem SQL novo e sem segredo novo: basta publicar a função e a pasta `painel/`.
- **29/11/2026 — painel 1.4.9:** opção "Manter conectado neste computador" na tela de entrada. Marcada: a sessão não cai por inatividade e continua ao reabrir o app, até clicar em Sair. Desmarcada: igual antes (sai sozinha após o tempo do menu Sessão). Clicar em Sair ou mudar o menu Sessão desliga a opção.
- **25/11/2026 — função licenca + painel 1.4.8:** Pix antigo pago depois de substituído (troca de preço, cobrança refeita perto de expirar ou "Cancelar" no painel) agora é aceito e renova a licença; antes o dinheiro entrava e a loja não renovava. Ao cancelar/trocar uma cobrança, o Pix também é cancelado no Mercado Pago. Se um pagamento não puder ser registrado, aparece ⚠️ em Atividade.

## Aviso
Testado apenas de forma simulada; faça um pagamento real de teste antes de vender. Contrato de licença e nota fiscal da mensalidade exigem advogado e contador.
