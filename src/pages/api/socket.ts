import type { NextApiRequest, NextApiResponse } from "next";
import { Server as ServerIO } from "socket.io";
import type { Server as NetServer } from "http";
import type { Socket as NetSocket } from "net";
import { setIO, getIO } from "@/lib/socket-server";
import { authorizeSocketForNegocio } from "@/lib/socket-auth";
import type { StaffRole } from "@/lib/jwt";

export const config = {
  api: {
    bodyParser: false,
  },
};

interface SocketServer extends NetServer {
  io?: ServerIO;
}

interface SocketWithServer extends NetSocket {
  server: SocketServer;
}

interface NextApiResponseWithSocket extends NextApiResponse {
  socket: SocketWithServer;
}

export default function SocketHandler(
  req: NextApiRequest,
  res: NextApiResponseWithSocket
) {
  const existingIO = getIO();
  if (existingIO) {
    if (res.socket?.server && !res.socket.server.io) {
      res.socket.server.io = existingIO;
    }
    const engine = (existingIO as any).engine;
    if (engine && typeof engine.handleRequest === "function" && req.url?.includes("EIO=")) {
      engine.handleRequest(req, res);
      return;
    }
    return res.end();
  }

  let ioInstance = res.socket?.server?.io;
  if (!ioInstance) {
    console.log("[Socket.IO] Inicializando servidor Socket.IO...");
    const io = new ServerIO(res.socket.server as any, {
      path: "/api/socket",
      addTrailingSlash: false,
      cors: {
        origin: "*",
        methods: ["GET", "POST"],
      },
      transports: ["websocket", "polling"],
    });

    io.on("connection", async (socket) => {
      const authorizedNegocios = new Map<string, StaffRole>();
      socket.data.authorizedNegocios = authorizedNegocios;

      const getAuthParams = () => ({
        cookieHeader: socket.handshake.headers.cookie,
        authToken: typeof socket.handshake.auth?.token === "string" ? socket.handshake.auth.token : undefined,
        authorizationHeader:
          typeof socket.handshake.headers.authorization === "string"
            ? socket.handshake.headers.authorization
            : undefined,
        staffHeader:
          typeof socket.handshake.headers["x-staff-token"] === "string"
            ? (socket.handshake.headers["x-staff-token"] as string)
            : undefined,
      });

      const qNegocioId =
        typeof socket.handshake.query.negocio_id === "string"
          ? socket.handshake.query.negocio_id.trim()
          : "";
      if (qNegocioId) {
        const auth = await authorizeSocketForNegocio(getAuthParams(), qNegocioId);
        if (auth.authorized) {
          authorizedNegocios.set(qNegocioId, auth.role || "COCINA");
          const room = `negocio_${qNegocioId}`;
          socket.join(room);
          console.log(`[Socket.IO] Socket ${socket.id} (${auth.role}) se unió automáticamente a ${room}`);
        } else {
          console.warn(`[Socket.IO] Acceso denegado por query a negocio_${qNegocioId}: ${auth.reason}`);
          socket.emit("auth_error", { negocio_id: qNegocioId, error: auth.reason });
        }
      }

      socket.on("join_negocio", async (negocio_id: string, ack?: (res: any) => void) => {
        const targetId = typeof negocio_id === "string" ? negocio_id.trim() : "";
        if (!targetId) {
          ack?.({ ok: false, error: "negocio_id requerido" });
          return;
        }
        const auth = await authorizeSocketForNegocio(getAuthParams(), targetId);
        if (!auth.authorized) {
          console.warn(`[Socket.IO] Acceso denegado en join_negocio a negocio_${targetId}: ${auth.reason}`);
          socket.emit("auth_error", { negocio_id: targetId, error: auth.reason });
          ack?.({ ok: false, error: auth.reason });
          return;
        }
        authorizedNegocios.set(targetId, auth.role || "COCINA");
        const room = `negocio_${targetId}`;
        socket.join(room);
        console.log(`[Socket.IO] Socket ${socket.id} (${auth.role}) se unió a ${room}`);
        ack?.({ ok: true, negocio_id: targetId, role: auth.role });
      });

      socket.on("producto_actualizado", (data: any) => {
        const targetId = data?.negocio_id ? String(data.negocio_id).trim() : "";
        const role = targetId ? authorizedNegocios.get(targetId) : undefined;
        if (targetId && role && ["COCINA", "MESERO", "CAJERO", "ADMIN", "SUPERADMIN"].includes(role)) {
          socket.to(`negocio_${targetId}`).emit("producto_actualizado", data);
        } else if (targetId) {
          socket.emit("auth_error", { negocio_id: targetId, error: "No autorizado para emitir producto_actualizado." });
        }
      });

      // item_cancelado y pedido_cancelado solo pueden ser emitidos por el servidor tras validar autorización y BD
      socket.on("item_cancelado", (data: any) => {
        const targetId = data?.negocio_id ? String(data.negocio_id).trim() : "";
        console.warn(`[Socket.IO] Intento bloqueado de emitir 'item_cancelado' desde cliente (${socket.id})`);
        socket.emit("auth_error", {
          negocio_id: targetId || undefined,
          error: "Evento item_cancelado reservado exclusivamente al servidor.",
        });
      });

      socket.on("pedido_cancelado", (data: any) => {
        const targetId = data?.negocio_id ? String(data.negocio_id).trim() : "";
        console.warn(`[Socket.IO] Intento bloqueado de emitir 'pedido_cancelado' desde cliente (${socket.id})`);
        socket.emit("auth_error", {
          negocio_id: targetId || undefined,
          error: "Evento pedido_cancelado reservado exclusivamente al servidor.",
        });
      });

      socket.on("disconnect", () => {
        // Desconexión normal
      });
    });

    res.socket.server.io = io;
    setIO(io);
    ioInstance = io;
  } else {
    setIO(ioInstance);
  }

  const engine = (ioInstance as any)?.engine;
  if (engine && typeof engine.handleRequest === "function" && req.url?.includes("EIO=")) {
    engine.handleRequest(req, res);
    return;
  }

  res.end();
}
