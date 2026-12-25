;;; siasun-spf.el --- SIASUN SPF with Eglot -*- lexical-binding: t; -*-

(require 'eglot)

(define-derived-mode siasun-spf-mode prog-mode "SIASUN SPF"
  "Edit SIASUN robot programs."
  (setq-local comment-start "// "
              comment-end ""
              indent-tabs-mode nil
              tab-width 4))

(add-to-list 'auto-mode-alist '("\\.\\(?:spf\\|SPF\\|txt\\|TXT\\)\\'" . siasun-spf-mode))
(add-to-list 'eglot-server-programs
             `(siasun-spf-mode
               ,(expand-file-name "~/.local/bin/siasun-spf-lsp")
               "--stdio"))
(add-hook 'siasun-spf-mode-hook #'eglot-ensure)

(provide 'siasun-spf)
;;; siasun-spf.el ends here
