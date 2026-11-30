# WhatsApp API local

1. Execute npm install.
2. Execute npm start.
3. Abra http://localhost:3000.
4. No celular: WhatsApp > Aparelhos conectados > Conectar aparelho.

A sessão fica salva em auth/ para não exigir novo QR a cada inicialização.

## Deploy no Render

Use o `render.yaml` deste diretório. Ele configura a API como Web Service, usa a porta do Render, salva a sessão em `/var/data/auth` e ativa um health-check a cada 5 minutos quando `RENDER_EXTERNAL_URL` estiver disponível.

O Persistent Disk exige plano pago. O ping interno não impede o modo gratuito de dormir; para manter a API ativa, use um monitor externo ou um plano pago.
