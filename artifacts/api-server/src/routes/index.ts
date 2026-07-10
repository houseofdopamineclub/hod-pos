import { Router, type IRouter } from "express";
import healthRouter from "./health";
import downloadRouter from "./download";
import whatsappRouter from "./whatsapp";
import emailRouter from "./email";

const router: IRouter = Router();

router.use(healthRouter);
router.use(downloadRouter);
router.use(whatsappRouter);
router.use(emailRouter);

export default router;
