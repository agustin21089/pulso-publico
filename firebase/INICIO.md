# PULSO en Firebase Hosting

## Activar las dos direcciones

Usá tu cuenta de Google para publicar la misma versión en pulsoar.web.app y pulso-ar.web.app. En Cloud Shell, ejecutá este comando desde la raíz del repositorio.

```bash
bash firebase/publicar.sh
```

Cuando Google lo solicite, autorizá Cloud Shell. Si tu cuenta aún no usa Firebase, [abrí primero Firebase](https://console.firebase.google.com/) y revisá las condiciones del servicio.

El comando crea el proyecto pulso-rosario-21089 si falta y solicita los dos nombres. Usa únicamente Hosting estático. No vincula facturación ni habilita Blaze. No compartas claves ni códigos de sesión. Si un nombre está ocupado, intenta publicar el otro. No reemplaza sitios que no reconoce.

## Comprobar

Al terminar, la terminal indica qué direcciones pudo verificar. Abrí las dos, elegí Rosario y comprobá el horario de la observación. La fuente de los cortes es GitHub Pages. La app incluye un respaldo con su fecha original para interrupciones. Los cambios de interfaz requieren volver a publicar la carpeta app con este comando.

[Documentación oficial](https://firebase.google.com/docs/hosting/multisites) · [Límites del plan gratuito](https://firebase.google.com/docs/hosting/usage-quotas-pricing)
