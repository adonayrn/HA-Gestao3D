const PARTE = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const INTERNO = new RegExp(`^(?:10\\.${PARTE}|192\\.168|172\\.(?:1[6-9]|2\\d|3[01]))\\.${PARTE}\\.${PARTE}$`);

/** IPs reservados para redes internas, que a internet não alcança: 10.x, 172.16 a 172.31 e 192.168.x. */
export const ehIpInterno = (host: string) => INTERNO.test(host);
