import type { NextApiRequest, NextApiResponse } from "next";
import { Server as ServerIO } from "socket.io";
import type { Server as NetServer } from "http";
import type { Socket as NetSocket } from "net";
import { setIO, getIO } from "@/lib/socket-server";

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

    io.on("connection", (socket) => {
      const qNegocioId = socket.handshake.query.negocio_id as string | undefined;
      if (qNegocioId) {
        const room = `negocio_${qNegocioId}`;
        socket.join(room);
        console.log(`[Socket.IO] Socket ${socket.id} se unió automáticamente a ${room}`);
      }

      socket.on("join_negocio", (negocio_id: string) => {
        if (negocio_id) {
          const room = `negocio_${negocio_id}`;
          socket.join(room);
          console.log(`[Socket.IO] Socket ${socket.id} se unió a ${room}`);
        }
      });

      socket.on("producto_actualizado", (data: any) => {
        if (data?.negocio_id) {
          socket.to(`negocio_${data.negocio_id}`).emit("producto_actualizado", data);
        }
      });

      socket.on("item_cancelado", (data: any) => {
        if (data?.negocio_id) {
          socket.to(`negocio_${data.negocio_id}`).emit("item_cancelado", data);
        }
      });

      socket.on("pedido_cancelado", (data: any) => {
        if (data?.negocio_id) {
          socket.to(`negocio_${data.negocio_id}`).emit("pedido_cancelado", data);
        }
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
